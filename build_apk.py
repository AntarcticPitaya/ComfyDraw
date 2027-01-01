"""Build and verify a signed APK on Windows, without Gradle or a private release key."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
ANDROID = ROOT / 'apk'
WWW = ROOT / 'project' / 'www'
NS = '{http://schemas.android.com/apk/res/android}'
ASSETS = """
index.html motion.css motion.js studio.css nai-studio.css studio-link.css studio-link.js dialog.js api.js console-panel.js
skill-library.js llm-panel.js worldbooks.js app.js tags.js nai-tags.js nai-studio.js drafts.js creative-backup.js wf.js local_workflows.js
cselect.js artist-data.js artist-nsfw-data.js artist-pixiv-uid-data.js artist-alias-data.js artist-search.js artist-lab.js
ARTIST-DATA-NOTICE.txt NAI5-SKILLS-LICENSE.txt NAI5-SKILLS-NOTICE.txt
NAI-STYLE-CRAFT-LICENSE.txt NAI-STYLE-CRAFT-NOTICE.txt
""".split()


def run(*args, env=None):
    subprocess.run([str(arg) for arg in args], check=True, env=env, cwd=ROOT)


def signing_config(jdk: Path):
    """Pass passwords to keytool and apksigner via the child environment only."""
    env = os.environ.copy()
    if env.get('STUDIO_KEYSTORE'):
        store = Path(env['STUDIO_KEYSTORE']).expanduser().resolve()
        if not store.is_file():
            raise FileNotFoundError(store)
        if not env.get('STUDIO_KEY_ALIAS') or not env.get('STUDIO_STORE_PASS'):
            raise SystemExit('Set both STUDIO_KEY_ALIAS and STUDIO_STORE_PASS for custom signing.')
        alias = env['STUDIO_KEY_ALIAS']
        env['STUDIO_KEY_PASS'] = env.get('STUDIO_KEY_PASS') or env['STUDIO_STORE_PASS']
        return store, alias, env

    if any(env.get(k) for k in ('STUDIO_KEY_ALIAS', 'STUDIO_STORE_PASS', 'STUDIO_KEY_PASS')):
        raise SystemExit('Set STUDIO_KEYSTORE for custom signing, or unset all signing variables.')

    # Keep development material out of both the repository and generated archives.
    dev = Path.home() / '.android' / 'HuiHuaStudio'
    dev.mkdir(parents=True, exist_ok=True, mode=0o700)
    store = dev / 'development.p12'
    credential = dev / 'development.pass'
    alias = 'studio-dev'
    if store.exists() and not credential.exists():
        raise SystemExit('Missing development.pass; restore the development signing files together.')
    if not credential.exists():
        with credential.open('x', encoding='ascii') as f:
            f.write(secrets.token_urlsafe(30))
    env['STUDIO_STORE_PASS'] = env['STUDIO_KEY_PASS'] = credential.read_text('ascii').strip()
    if not store.exists():
        print('Creating a local development signing key.')
        run(jdk / 'keytool.exe', '-genkeypair', '-storetype', 'PKCS12',
            '-keystore', store, '-alias', alias, '-keyalg', 'RSA', '-keysize', '3072',
            '-validity', '10000', '-dname', 'CN=Studio Development',
            '-storepass:env', 'STUDIO_STORE_PASS', '-keypass:env', 'STUDIO_KEY_PASS', env=env)
    return store, alias, env


def build(stage: Path, output: Path):
    from tools.shared_assets import verify
    verify()
    if not os.getenv('JAVA_HOME') or not os.getenv('ANDROID_SDK_ROOT'):
        raise SystemExit('Set JAVA_HOME and ANDROID_SDK_ROOT. See BUILD.md.')
    jdk = Path(os.environ['JAVA_HOME']).resolve() / 'bin'
    sdk = Path(os.environ['ANDROID_SDK_ROOT']).resolve()
    tools = sdk / 'build-tools' / os.getenv('STUDIO_BUILD_TOOLS', '34.0.0')
    platform = sdk / 'platforms' / 'android-35' / 'android.jar'
    for path in (jdk/'javac.exe', jdk/'java.exe', jdk/'keytool.exe', tools/'aapt2.exe',
                 tools/'zipalign.exe', tools/'lib/d8.jar', tools/'lib/apksigner.jar', platform):
        if not path.is_file():
            raise FileNotFoundError(path)

    manifest = ANDROID / 'AndroidManifest.xml'
    root = ET.parse(manifest).getroot()
    version = root.attrib[NS + 'versionName']
    minimum = root.find('uses-sdk').attrib[NS + 'minSdkVersion']
    assets, gen, obj, dex = (stage / part for part in ('assets', 'gen', 'obj', 'dex'))
    for directory in (assets, gen, obj, dex):
        directory.mkdir()
    for name in ASSETS:
        shutil.copyfile(WWW / name, assets / name)

    print('Compiling resources and Java sources for', version)
    unsigned = stage / 'unsigned.apk'
    run(tools / 'aapt2.exe', 'compile', '--dir', ANDROID / 'res', '-o', stage / 'res.zip')
    run(tools / 'aapt2.exe', 'link', '-o', unsigned, '-I', platform, '--manifest', manifest,
        '-A', assets, '--java', gen, stage / 'res.zip')
    src = sorted((ANDROID / 'src').rglob('*.java')) + sorted(gen.rglob('*.java'))
    run(jdk / 'javac.exe', '-source', '8', '-target', '8', '-encoding', 'UTF-8',
        '-bootclasspath', platform, '-classpath', platform, '-d', obj, *src)
    jar = stage / 'classes.jar'
    with ZipFile(jar, 'w') as archive:
        for path in sorted(obj.rglob('*.class')):
            archive.write(path, path.relative_to(obj).as_posix())

    print('Converting classes to DEX and aligning APK')
    run(jdk / 'java.exe', '-Xmx1024M', '-cp', tools / 'lib/d8.jar', 'com.android.tools.r8.D8',
        '--lib', platform, '--min-api', minimum, '--output', dex, jar)
    with ZipFile(unsigned, 'a', ZIP_DEFLATED) as archive:
        archive.write(dex / 'classes.dex', 'classes.dex')
        for path in sorted(dex.glob('classes[0-9]*.dex')):
            archive.write(path, path.name)
    aligned = stage / 'aligned.apk'
    run(tools / 'zipalign.exe', '-p', '4', unsigned, aligned)

    store, alias, env = signing_config(jdk)
    signed = stage / 'signed.apk'
    signer = (jdk / 'java.exe', '-jar', tools / 'lib/apksigner.jar')
    run(*signer, 'sign', '--ks', store, '--ks-key-alias', alias,
        '--ks-pass', 'env:STUDIO_STORE_PASS', '--key-pass', 'env:STUDIO_KEY_PASS',
        '--out', signed, aligned, env=env)
    run(*signer, 'verify', '--print-certs', signed)
    run(tools / 'zipalign.exe', '-c', '4', signed)
    output.mkdir(parents=True, exist_ok=True)
    suffix = 'signed' if os.getenv('STUDIO_KEYSTORE') else 'dev'
    target = output / f'ComfyDraw-{version}-{suffix}.apk'
    shutil.copyfile(signed, target)
    print('Verified APK:', target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'dist')
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='studio-apk-') as tmp:
        build(Path(tmp), options.output_dir.resolve())
