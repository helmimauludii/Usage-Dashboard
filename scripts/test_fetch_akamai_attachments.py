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


def report_payload(scope=SCOPE):
    return ("#METADATA_START\nstart,2026-12-16T00:00:00+07:00\nend,2026-12-17T00:00:00+07:00\n"
            "groupBy,responseCode\nresponseCode,403\ncpcode," + ",".join(scope) + "\n#METADATA_END\n").encode()


class FetchAttackTests(unittest.TestCase):
    def test_scope_filter_and_billing_classifier(self):
        self.assertIsNotNone(fetcher.attack_metadata(report_payload(), set(SCOPE)))
        self.assertIsNone(fetcher.attack_metadata(report_payload(["other-customer"]), set(SCOPE)))
        self.assertEqual(fetcher.csv_kind("Daily Usage Komdigi-CP Code data.csv"), "cp-code")

    def test_all_daily_reports_saved_in_manifest(self):
        message = email.message.EmailMessage()
        message["From"] = "noreply@akamai.com"
        message["Date"] = "Thu, 17 Dec 2026 16:15:57 +0000"
        message.set_content("Report ready")
        message.add_attachment(report_payload(), maintype="text", subtype="csv",
                               filename="Traffic by Hostname_bytes_by_response_1797524157.csv")
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(fetcher, "search_messages", return_value=[b"1", b"2"]), \
                 patch.object(fetcher, "fetch_message", return_value=message):
                manifest = fetcher.download_attack_reports(object(), Path(directory))
            records = json.loads(manifest.read_text())
            self.assertEqual(len(records), 2)
            self.assertIn("2026-12-16/attack-403", records[0]["path"])
            self.assertTrue(Path(records[0]["path"]).exists())
            self.assertEqual(records[0]["receivedAt"], "2026-12-17T16:15:57+00:00")


if __name__ == "__main__":
    unittest.main()
