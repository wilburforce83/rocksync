"""Inspect a native Forge distributable and launch its extracted executable."""

import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path


def run(*args):
    subprocess.run(args, check=True)


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def verify_mac(archive, root, version, arch):
    run("unzip", "-tq", archive)
    run("ditto", "-x", "-k", archive, root)
    app = root / "RockSync.app"
    plist = app / "Contents/Info.plist"
    assert output("plutil", "-extract", "CFBundleShortVersionString", "raw", plist) == version
    name = output("plutil", "-extract", "CFBundleExecutable", "raw", plist)
    executable = app / "Contents/MacOS" / name
    assert output("lipo", "-archs", executable) == {"arm64": "arm64", "x64": "x86_64"}[arch]
    run("codesign", "--verify", "--deep", "--strict", "--verbose", app)
    for binding in (app / "Contents/Resources").rglob("*.node"):
        run("codesign", "--verify", "--strict", binding)
    return executable


def verify_windows(installer, root):
    folder = installer.parent
    releases = (folder / "RELEASES").read_bytes()
    digest, name, size = releases.decode("utf-8-sig").split()
    assert Path(name).name == name and name.endswith("-full.nupkg")
    package = (folder / name).read_bytes()
    assert int(size) == len(package)
    # Squirrel's RELEASES record uses SHA-1. Public downloads use SHA-256.
    assert hashlib.sha1(package).hexdigest() == digest.lower()
    # Squirrel embeds a ZIP in the PE resources before the end of the EXE.
    data = installer.read_bytes()
    end = data.rindex(b"PK\x05\x06") + 22
    with zipfile.ZipFile(io.BytesIO(data[:end])) as setup:
        assert setup.testzip() is None and "Update.exe" in setup.namelist()
        assert setup.read("RELEASES") == releases and setup.read(name) == package
    with zipfile.ZipFile(io.BytesIO(package)) as archive:
        archive.extractall(root)
    executable = root / "lib/net45/rocksync.exe"
    with executable.open("rb") as binary:
        assert binary.read(2) == b"MZ"
        binary.seek(0x3C)
        binary.seek(int.from_bytes(binary.read(4), "little"))
        assert binary.read(6) == b"PE\0\0\x64\x86", "Expected an x64 executable"
    return executable


def verify_linux(deb, root, version):
    assert output("dpkg-deb", "-f", deb, "Package") == "rocksync"
    assert output("dpkg-deb", "-f", deb, "Architecture") == "amd64"
    assert output("dpkg-deb", "-f", deb, "Version") == version.replace("-", "~")
    run("dpkg-deb", "-x", deb, root)
    assert (root / "usr/bin/rocksync").is_symlink()
    assert "Exec=rocksync " in (root / "usr/share/applications/rocksync.desktop").read_text()
    return root / "usr/lib/rocksync/rocksync"


def main():
    if not __debug__:
        raise RuntimeError("Release verification requires assertions")
    version = json.loads(Path("package.json").read_text())["version"]
    if os.environ.get("GITHUB_REF_TYPE") == "tag":
        assert os.environ["GITHUB_REF_NAME"] == "v" + version, "Tag and package version differ"
    arch = output("node", "-p", "process.arch")
    target = sys.platform + "-" + arch
    if len(sys.argv) > 1:
        assert target == sys.argv[1], "Unexpected native runner architecture"
    build = Path("out/make")
    with tempfile.TemporaryDirectory(prefix="rocksync-check-") as temp:
        root = Path(temp)
        if sys.platform == "darwin":
            package = build / f"zip/darwin/{arch}/RockSync-darwin-{arch}-{version}.zip"
            executable = verify_mac(package, root, version, arch)
        elif target == "win32-x64":
            package = build / f"squirrel.windows/x64/RockSync-{version} Setup.exe"
            executable = verify_windows(package, root)
        elif target == "linux-x64":
            package = build / f"deb/x64/rocksync_{version.replace('-', '~')}_amd64.deb"
            executable = verify_linux(package, root, version)
        else:
            raise RuntimeError("Unsupported target " + target)
        resources = executable.parent / "resources"
        if sys.platform == "darwin":
            resources = executable.parents[1] / "Resources"
        for item in ("app.asar", "io-worker.cjs", "rocksync_commit.node", "LICENSE",
                     "THIRD_PARTY_NOTICES.md", "tag-reader-licences.txt"):
            assert (resources / item).stat().st_size > 0, item
        assert (resources / "app.asar.unpacked/node_modules/drivelist/build/Release/drivelist.node").is_file()
        run("node", "tests/e2e/release-smoke.mjs", executable)
    # Normalise before hashing so GitHub won't rename the downloadable files.
    dest = Path("out/verified") / package.name.replace(" ", ".").replace("~", ".")
    dest.parent.mkdir(exist_ok=True)
    shutil.copyfile(package, dest)
    print("Verified", dest)


if __name__ == "__main__":
    main()
