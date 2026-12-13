"""Check the final app identity and sealed resources without changing the app."""
import plistlib
import re
import subprocess
import sys
from pathlib import Path


def check(app):
    with (app / 'Contents/Info.plist').open('rb') as stream:
        info = plistlib.load(stream)
    if info.get('CFBundleIdentifier') != 'com.dssh.desktop':
        raise ValueError('Unexpected macOS application bundle identifier')
    if not (app / 'Contents/_CodeSignature/CodeResources').is_file():
        raise ValueError('Application has no sealed resources; sign the complete .app bundle')
    subprocess.run(['codesign', '--verify', '--deep', '--strict', '--verbose=2', str(app)], check=True)
    result = subprocess.run(['codesign', '-dv', '--verbose=2', str(app)], check=True, capture_output=True, text=True)
    match = re.search(r'^Identifier=(.+)$', result.stderr, re.M)
    if not match or match.group(1) != info['CFBundleIdentifier']:
        raise ValueError('Code signing identity does not match CFBundleIdentifier')
    print(f'Application identity and sealed resources verified: {app}')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python3 scripts/check-macos-signature.py <app>')
    check(Path(sys.argv[1]))
