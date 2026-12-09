from pathlib import Path

from omp_worker import cache


def tree(path: Path) -> dict:
    return {
        f.relative_to(path).as_posix(): f.read_bytes()
        for f in path.rglob("*")
        if f.is_file() and f.name != cache.MARK
    }


def test_bucket_cache(store, tmp_path, monkeypatch):
    src = tmp_path / "hub"
    (src / "sub").mkdir(parents=True)
    (src / "config.json").write_text("{}")
    (src / "sub" / "weights.bin").write_bytes(b"\x01" * 4096)
    (src / "link.bin").symlink_to(src / "sub" / "weights.bin")
    calls = []

    def hub(model_id):
        calls.append(model_id)
        return str(src)

    monkeypatch.setenv("OMP_MODEL_CACHE", str(tmp_path / "a"))
    cache.uploads.clear()
    assert cache.fetch(store, "m-test", hub) == str(src)
    cache.uploads["m-test"].join()
    assert f"models/m-test/{cache.MARK}" in cache.keys(store, "models/m-test/")

    # a second worker reads the bucket and never asks the hub
    monkeypatch.setenv("OMP_MODEL_CACHE", str(tmp_path / "b"))
    seen = []
    got = Path(cache.fetch(store, "m-test", hub, lambda done, total: seen.append((done, total))))
    assert seen and seen[-1][0] == seen[-1][1] > 4096
    assert got == tmp_path / "b" / "m-test" and tree(got) == tree(src) and calls == ["m-test"]
    # and the same worker reuses its folder
    store.s3.delete_object(Bucket=store.bucket, Key=f"models/m-test/{cache.MARK}")
    assert cache.fetch(store, "m-test", hub) == str(got) and calls == ["m-test"]


def test_half_upload_is_ignored(store, tmp_path, monkeypatch):
    store.s3.put_object(Bucket=store.bucket, Key="models/m-half/config.json", Body=b"{}")
    monkeypatch.setenv("OMP_MODEL_CACHE", str(tmp_path / "c"))
    assert cache.pull(store, "models/m-half/", tmp_path / "c" / "m-half") is False
