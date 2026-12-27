#!/usr/bin/env python3
"""Download Akamai scheduled-report CSV attachments from an IMAP mailbox.

Required environment variables:
  AKAMAI_IMAP_HOST
  AKAMAI_IMAP_USER
  AKAMAI_IMAP_PASSWORD

Optional environment variables:
  AKAMAI_IMAP_PORT            default: 993
  AKAMAI_IMAP_MAILBOX         default: INBOX
  AKAMAI_MAIL_SUBJECT_FILTER  default: Daily Usage Komdigi
  AKAMAI_SEARCH_SINCE_DAYS    default: 3
  AKAMAI_ATTACK_SUBJECT_FILTER  optional extra 403 report subject
  AKAMAI_ATTACK_SEARCH_SINCE_DAYS  default: 62
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import email
import imaplib
import io
import json
import os
import re
import sys
from email.header import decode_header
from email.utils import parseaddr, parsedate_to_datetime
from pathlib import Path


def env(name: str, default: str | None = None) -> str:
    value = os.environ.get(name)
    if value is None or value == "":
        value = default
    if value is None or value == "":
        raise SystemExit(f"Missing required environment variable: {name}")
    return value


def compact_secret(value: str) -> str:
    return "".join(value.split())


def decode_filename(value: str | None) -> str:
    if not value:
        return ""
    decoded = []
    for part, encoding in decode_header(value):
        if isinstance(part, bytes):
            decoded.append(part.decode(encoding or "utf-8", errors="replace"))
        else:
            decoded.append(part)
    return "".join(decoded)


def safe_filename(filename: str) -> str:
    return re.sub(r"[/\\\0]", "_", filename).strip()


def report_date_from_name(filename: str) -> str:
    match = re.search(r"(\d{4}-\d{2}-\d{2})", filename)
    if match:
        return match.group(1)
    return dt.date.today().isoformat()


def csv_kind(filename: str) -> str | None:
    lowered = filename.lower()
    if not lowered.endswith(".csv"):
        return None
    if "cp code" in lowered or "cp-code" in lowered:
        return "cp-code"
    if "summary" in lowered:
        return "summary"
    if "daily usage" in lowered or "daily-usage" in lowered:
        return "daily"
    return None


def search_messages(client: imaplib.IMAP4_SSL, subject_filter: str, since_days: int) -> list[bytes]:
    since_date = (dt.date.today() - dt.timedelta(days=since_days)).strftime("%d-%b-%Y")
    criteria = f'(SINCE "{since_date}" SUBJECT "{subject_filter}")'
    status, data = client.search(None, criteria)
    if status != "OK":
        raise RuntimeError(f"IMAP search failed: {status}")
    return data[0].split()


def search_akamai_messages(client: imaplib.IMAP4_SSL, since_days: int) -> list[bytes]:
    since_date = (dt.date.today() - dt.timedelta(days=since_days)).strftime("%d-%b-%Y")
    status, data = client.search(None, f'(SINCE "{since_date}" FROM "noreply@akamai.com")')
    if status != "OK":
        raise RuntimeError(f"IMAP sender search failed: {status}")
    return data[0].split()


def fetch_message(client: imaplib.IMAP4_SSL, msg_id: bytes) -> email.message.Message:
    status, data = client.fetch(msg_id, "(BODY.PEEK[])")
    if status != "OK":
        raise RuntimeError(f"IMAP fetch failed for message {msg_id!r}: {status}")
    return email.message_from_bytes(data[0][1])


def read_attack_metadata(payload: bytes) -> dict[str, list[str]] | None:
    text = payload.decode("utf-8-sig")
    if "#METADATA_START" not in text or "#METADATA_END" not in text:
        return None
    block = text.split("#METADATA_START", 1)[1].split("#METADATA_END", 1)[0]
    return {row[0]: row[1:] for row in csv.reader(io.StringIO(block)) if row}


def attack_metadata(payload: bytes, expected_scope: set[str] | dict) -> dict[str, list[str]] | None:
    metadata = read_attack_metadata(payload)
    if metadata is None:
        return None
    if metadata.get("responseCode") != ["403"] or metadata.get("groupBy") != ["responseCode"]:
        return None
    actual = set(metadata.get("cpcode", []))
    if isinstance(expected_scope, set):
        return metadata if actual == expected_scope else None
    scopes = [{"cpCodes": expected_scope["cpCodes"]}, *expected_scope.get("reportScopes", [])]
    try:
        start = dt.datetime.fromisoformat(metadata["start"][0]).date().isoformat()
        end = dt.datetime.fromisoformat(metadata["end"][0]).date().isoformat()
    except (KeyError, IndexError, ValueError):
        return None
    for scope in scopes:
        if actual != set(scope["cpCodes"]):
            continue
        if scope.get("validFrom") and start < scope["validFrom"]:
            continue
        if scope.get("validUntil") and end > scope["validUntil"]:
            continue
        return metadata
    return None


def download_attack_reports(client: imaplib.IMAP4_SSL, out_root: Path) -> Path:
    subjects = list(dict.fromkeys([
        env("AKAMAI_ATTACK_SUBJECT_FILTER", "Error 403 Bytes"),
        "Error 403 Bytes",
        "Traffic by Hostname",
    ]))
    since_days = int(env("AKAMAI_ATTACK_SEARCH_SINCE_DAYS", "62"))
    scope_path = Path(__file__).resolve().parent.parent / "data/komdigi-attack-scope.json"
    scope_config = json.loads(scope_path.read_text())
    expected_cp_codes = set(scope_config["cpCodes"])
    reports = []
    message_ids = set()
    for subject in subjects:
        matches = search_messages(client, subject, since_days)
        print(f"403 search subject '{subject}': {len(matches)} message(s).", file=sys.stderr)
        message_ids.update(matches)
    sender_matches = search_akamai_messages(client, since_days)
    print(f"403 sender search: {len(sender_matches)} Akamai message(s).", file=sys.stderr)
    message_ids.update(sender_matches)
    scanned_csvs = 0
    for msg_id in sorted(message_ids, key=int):
        message = fetch_message(client, msg_id)
        if parseaddr(message.get("From", ""))[1].lower() != "noreply@akamai.com":
            continue
        for part in message.walk():
            filename = safe_filename(decode_filename(part.get_filename()))
            if not filename.lower().endswith(".csv"):
                continue
            payload = part.get_payload(decode=True)
            if not payload:
                continue
            scanned_csvs += 1
            try:
                metadata = attack_metadata(payload, scope_config)
            except UnicodeDecodeError:
                metadata = None
            if metadata is None:
                if "bytes_by_response" in filename.lower() or "403" in filename.lower():
                    print(f"Ignoring 403 attachment with a different filter or CP Code scope: {filename}", file=sys.stderr)
                    try:
                        raw = read_attack_metadata(payload)
                    except UnicodeDecodeError:
                        raw = None
                    details = {"metadataPresent": raw is not None}
                    if raw is not None:
                        actual_scope = set(raw.get("cpcode", []))
                        details.update({"groupBy": raw.get("groupBy"), "responseCode": raw.get("responseCode"),
                                        "missingCpCodes": sorted(expected_cp_codes - actual_scope),
                                        "extraCpCodes": sorted(actual_scope - expected_cp_codes),
                                        "periodStart": raw.get("start"), "periodEnd": raw.get("end")})
                    print(f"403 rejection details: {json.dumps(details, sort_keys=True)}", file=sys.stderr)
                continue
            start = dt.datetime.fromisoformat(metadata["start"][0]).date().isoformat()
            out_dir = out_root / start / "attack-403"
            out_dir.mkdir(parents=True, exist_ok=True)
            out_path = out_dir / filename
            out_path.write_bytes(payload)
            received_at = parsedate_to_datetime(message["Date"]).isoformat() if message.get("Date") else None
            reports.append({"path": str(out_path), "receivedAt": received_at})
    manifest = out_root / "attack-403-manifest.json"
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(json.dumps(reports), encoding="utf-8")
    print(f"Scanned {scanned_csvs} Akamai CSV attachment(s).", file=sys.stderr)
    print(f"Downloaded {len(reports)} matching Komdigi 403 report(s).", file=sys.stderr)
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out-root", default="data/raw", help="Root folder for dated raw attachment folders")
    args = parser.parse_args()

    host = env("AKAMAI_IMAP_HOST")
    port = int(env("AKAMAI_IMAP_PORT", "993"))
    user = env("AKAMAI_IMAP_USER")
    password = compact_secret(env("AKAMAI_IMAP_PASSWORD"))
    mailbox = env("AKAMAI_IMAP_MAILBOX", "INBOX")
    subject_filter = env("AKAMAI_MAIL_SUBJECT_FILTER", "Daily Usage Komdigi")
    since_days = int(env("AKAMAI_SEARCH_SINCE_DAYS", "3"))

    downloaded: dict[str, Path] = {}

    provider = "Gmail" if host.lower() == "imap.gmail.com" else (
        "Microsoft" if "outlook" in host.lower() or "office365" in host.lower() else "Other IMAP")
    print(f"IMAP provider: {provider}; reading INBOX: {mailbox.upper() == 'INBOX'}.", file=sys.stderr)
    with imaplib.IMAP4_SSL(host, port) as client:
        client.login(user, password)
        status, _ = client.select(mailbox, readonly=True)
        if status != "OK":
            raise RuntimeError(f"IMAP mailbox selection failed: {status}")
        message_ids = search_messages(client, subject_filter, since_days)

        for msg_id in reversed(message_ids):
            message = fetch_message(client, msg_id)

            for part in message.walk():
                if part.get_content_maintype() == "multipart":
                    continue

                filename = safe_filename(decode_filename(part.get_filename()))
                kind = csv_kind(filename)
                if not filename or kind is None or kind in downloaded:
                    continue

                payload = part.get_payload(decode=True)
                if not payload:
                    continue

                report_date = report_date_from_name(filename)
                out_dir = Path(args.out_root) / report_date
                out_dir.mkdir(parents=True, exist_ok=True)
                out_path = out_dir / filename
                out_path.write_bytes(payload)
                downloaded[kind] = out_path

            if {"summary", "daily", "cp-code"}.issubset(downloaded):
                break

        downloaded["attack-manifest"] = download_attack_reports(client, Path(args.out_root))

    missing = {"summary", "daily"} - set(downloaded)
    if missing:
        print(f"Missing required Akamai attachment(s): {', '.join(sorted(missing))}", file=sys.stderr)
        return 1
    if "cp-code" not in downloaded:
        print("Optional Akamai CP Code attachment was not found; keeping existing dashboard CP Code data.", file=sys.stderr)

    github_output = os.environ.get("GITHUB_OUTPUT")
    lines = [f"{key}={path}" for key, path in sorted(downloaded.items())]
    if github_output:
        with open(github_output, "a", encoding="utf-8") as handle:
            for line in lines:
                handle.write(f"{line}\n")
    else:
        for line in lines:
            print(line)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
