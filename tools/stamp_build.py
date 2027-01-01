#!/usr/bin/env python3
"""Stamp the splash screen and the asset URLs before uploading this build."""
from datetime import datetime, timezone
from pathlib import Path
import re

page = Path(__file__).resolve().parents[1] / 'splasher/index.html'
raw = page.read_text(encoding="utf-8")
now = datetime.now(timezone.utc)
label = now.strftime("%Y%m%d%H%M%S")
iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
raw, count = re.subn(r'<time id="build-id" datetime="[^"]*">\d{14}</time>',
                     f'<time id="build-id" datetime="{iso}">{label}</time>', raw)
if count != 1:
    raise SystemExit("Expected one build label in the splash page")
raw, assets = re.subn(r'([?&;]v=)\d{14}(?=")', lambda match: match[1] + label, raw)
if not assets:
    raise SystemExit("Expected one or more stamped splash assets")
page.write_text(raw, encoding="utf-8")
print(label)
