import email.message
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("fetcher", Path(__file__).with_name("fetch-akamai-attachments.py"))
fetcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetcher)
SCOPE = json.loads((Path(__file__).resolve().parent.parent / "data/komdigi-attack-scope.json").read_text())["cpCodes"]
SCOPE_CONFIG = json.loads((Path(__file__).resolve().parent.parent / "data/komdigi-attack-scope.json").read_text())


def report_payload(scope=SCOPE, start="2026-12-16", end="2026-12-17"):
    return (f"#METADATA_START\nstart,{start}T00:00:00+07:00\nend,{end}T00:00:00+07:00\n"
            "groupBy,responseCode\nresponseCode,403\ncpcode," + ",".join(scope) + "\n#METADATA_END\n").encode()


class FetchAttackTests(unittest.TestCase):
    def test_fetch_does_not_mark_email_as_read(self):
        class Client:
            def fetch(self, msg_id, query):
                self.query = query
                return "OK", [(b"header", b"Subject: Report\r\n\r\nReport ready")]

        client = Client()
        self.assertEqual(fetcher.fetch_message(client, b"1")["Subject"], "Report")
        self.assertEqual(client.query, "(BODY.PEEK[])")

    def report_message(self, title):
        message = email.message.EmailMessage()
        message["From"] = "noreply@akamai.com"
        message["Subject"] = title
        message["Date"] = "Thu, 17 Dec 2026 16:15:57 +0000"
        message.set_content("Report ready")
        message.add_attachment(report_payload(), maintype="text", subtype="csv",
                               filename=f"{title}_bytes_by_response_1797524157.csv")
        return message

    def test_scope_filter_and_billing_classifier(self):
        self.assertIsNotNone(fetcher.attack_metadata(report_payload(), set(SCOPE)))
        self.assertIsNone(fetcher.attack_metadata(report_payload(["other-customer"]), set(SCOPE)))
        self.assertEqual(fetcher.csv_kind("Daily Usage Komdigi-CP Code data.csv"), "cp-code")

    def test_active_scope_is_explicit_and_date_bounded(self):
        active = SCOPE_CONFIG["reportScopes"][0]["cpCodes"]
        self.assertTrue(set(active) < set(SCOPE))
        current = report_payload(active, "2026-12-21", "2026-12-22")
        self.assertIsNotNone(fetcher.attack_metadata(current, SCOPE_CONFIG))
        self.assertIsNotNone(fetcher.attack_metadata(report_payload(), SCOPE_CONFIG))
        self.assertIsNone(fetcher.attack_metadata(report_payload(active), SCOPE_CONFIG))
        self.assertIsNone(fetcher.attack_metadata(report_payload(active[:-1], "2026-12-21", "2026-12-22"), SCOPE_CONFIG))
        self.assertIsNone(fetcher.attack_metadata(report_payload([*active, "other-customer"], "2026-12-21", "2026-12-22"), SCOPE_CONFIG))

    def test_daily_email_with_active_scope_is_saved(self):
        message = email.message.EmailMessage()
        message["From"] = "noreply@akamai.com"
        message["Date"] = "Tue, 22 Dec 2026 23:12:02 +0700"
        message.set_content("Report ready")
        message.add_attachment(report_payload(SCOPE_CONFIG["reportScopes"][0]["cpCodes"], "2026-12-21", "2026-12-22"),
                               maintype="text", subtype="csv", filename="Error 403 Bytes_bytes_by_response_1797894722.csv")
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(fetcher, "search_messages", return_value=[b"5"]), \
                 patch.object(fetcher, "search_akamai_messages", return_value=[b"5"]), \
                 patch.object(fetcher, "fetch_message", return_value=message):
                records = json.loads(fetcher.download_attack_reports(object(), Path(directory)).read_text())
            self.assertEqual(len(records), 1)
            self.assertIn("2026-12-21/attack-403", records[0]["path"])

    def test_all_daily_reports_saved_in_manifest(self):
        message = email.message.EmailMessage()
        message["From"] = "noreply@akamai.com"
        message["Date"] = "Thu, 17 Dec 2026 16:15:57 +0000"
        message.set_content("Report ready")
        message.add_attachment(report_payload(), maintype="text", subtype="csv",
                               filename="Traffic by Hostname_bytes_by_response_1797524157.csv")
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(fetcher, "search_messages", return_value=[b"1", b"2"]), \
                 patch.object(fetcher, "search_akamai_messages", return_value=[]), \
                 patch.object(fetcher, "fetch_message", return_value=message):
                manifest = fetcher.download_attack_reports(object(), Path(directory))
            records = json.loads(manifest.read_text())
            self.assertEqual(len(records), 2)
            self.assertIn("2026-12-16/attack-403", records[0]["path"])
            self.assertTrue(Path(records[0]["path"]).exists())
            self.assertEqual(records[0]["receivedAt"], "2026-12-17T16:15:57+00:00")

    def test_new_subject_and_old_reports_are_collected_once(self):
        messages = {b"1": self.report_message("Traffic by Hostname"),
                    b"2": self.report_message("Error 403 Bytes")}
        matches = {"Error 403 Bytes": [b"2"], "Traffic by Hostname": [b"1", b"2"]}
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict("os.environ", {"AKAMAI_ATTACK_SUBJECT_FILTER": "Traffic by Hostname"}), \
                 patch.object(fetcher, "search_akamai_messages", return_value=[b"1", b"2"]), \
                 patch.object(fetcher, "search_messages", side_effect=lambda client, subject, days: matches[subject]) as search, \
                 patch.object(fetcher, "fetch_message", side_effect=lambda client, msg_id: messages[msg_id]) as fetch:
                records = json.loads(fetcher.download_attack_reports(object(), Path(directory)).read_text())
            self.assertEqual(len(records), 2)
            self.assertEqual(search.call_count, 2)
            self.assertEqual(fetch.call_count, 2)
            self.assertTrue(any("Error 403 Bytes" in row["path"] for row in records))

    def test_custom_subject_does_not_disable_known_titles(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict("os.environ", {"AKAMAI_ATTACK_SUBJECT_FILTER": "Custom report"}), \
                 patch.object(fetcher, "search_akamai_messages", return_value=[]), \
                 patch.object(fetcher, "search_messages", return_value=[]) as search:
                fetcher.download_attack_reports(object(), Path(directory))
            self.assertEqual([call.args[1] for call in search.call_args_list],
                             ["Custom report", "Error 403 Bytes", "Traffic by Hostname"])

    def test_sender_discovery_accepts_valid_csv_without_known_title_or_filename(self):
        message = self.report_message("Renamed daily report")
        for part in message.iter_attachments():
            part.set_param("filename", "scheduled-report.csv", header="Content-Disposition")
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(fetcher, "search_messages", return_value=[]), \
                 patch.object(fetcher, "search_akamai_messages", return_value=[b"3"]), \
                 patch.object(fetcher, "fetch_message", return_value=message):
                records = json.loads(fetcher.download_attack_reports(object(), Path(directory)).read_text())
            self.assertEqual(len(records), 1)
            self.assertTrue(records[0]["path"].endswith("scheduled-report.csv"))

    def test_sender_discovery_still_rejects_wrong_customer(self):
        message = email.message.EmailMessage()
        message["From"] = "noreply@akamai.com"
        message.set_content("Report ready")
        message.add_attachment(report_payload(["other-customer"]), maintype="text", subtype="csv",
                               filename="scheduled-report.csv")
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(fetcher, "search_messages", return_value=[]), \
                 patch.object(fetcher, "search_akamai_messages", return_value=[b"4"]), \
                 patch.object(fetcher, "fetch_message", return_value=message):
                records = json.loads(fetcher.download_attack_reports(object(), Path(directory)).read_text())
            self.assertEqual(records, [])


if __name__ == "__main__":
    unittest.main()
