"""Check the final app identity and sealed resources without changing the app."""
import json
import plistlib
import re
import subprocess
import sys
from pathlib import Path


def version_tuple(value):
    return (tuple(map(int, value.split('.'))) + (0, 0))[:3]


def check(app):
    with (app / 'Contents/Info.plist').open('rb') as stream:
        info = plistlib.load(stream)
    if info.get('CFBundleIdentifier') != 'com.dssh.desktop':
        raise ValueError('Unexpected macOS application bundle identifier')
    runtime = app / 'Contents/Resources/rdp-runtime'
    if runtime.is_dir():
        config = Path(__file__).resolve().parents[1] / 'src-tauri/tauri.rdp.conf.json'
        target = json.loads(config.read_text())['bundle']['macOS']['minimumSystemVersion']
        if info.get('LSMinimumSystemVersion') != target:
            raise ValueError(f'Expected LSMinimumSystemVersion {target}')
        main = app / 'Contents/MacOS' / info['CFBundleExecutable']
        for binary in [main, runtime / 'dssh-rdp-client', *runtime.glob('*.dylib')]:
            output = subprocess.check_output(['otool', '-l', str(binary)], text=True)
            versions = re.findall(r'^\s*minos\s+([\d.]+)', output, re.M)
            versions += re.findall(r'cmd LC_VERSION_MIN_MACOSX\s+cmdsize \d+\s+version ([\d.]+)', output)
            if not versions or any(version_tuple(v) > version_tuple(target) for v in versions):
                raise ValueError(f'{binary.name} has incompatible macOS targets {versions}, expected <= {target}')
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
