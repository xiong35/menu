"""Build a private, self-contained archive without copying live credentials."""

from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from . import storage
from .paths import ROOT


lock = threading.Lock()


def snapshot(directory, dest, read_data):
    # Keep the live DB lock independent of remote image downloads.
    with closing(sqlite3.connect(directory / "menu.db")) as source, closing(
        sqlite3.connect(dest)
    ) as copy:
        source.backup(copy)
        copy.row_factory = sqlite3.Row
        copy.execute("PRAGMA secure_delete=ON")
        copy.execute("DELETE FROM sessions")
        copy.execute("UPDATE participants SET editor=lower(hex(randomblob(32))), mutation=NULL")
        copy.execute("UPDATE meals SET token=lower(hex(randomblob(24)))")
        copy.execute("UPDATE orders SET proof=lower(hex(randomblob(32)))")
        copy.commit()
        copy.execute("VACUUM")
        return read_data(copy)


def image_bytes(directory, name):
    key = storage.path(name)
    if storage.client:
        obj = storage.client.get_object(storage.BUCKET, key)
        if not 0 < obj.content_length <= storage.LIMIT:
            raise ValueError("Invalid image size")
        raw = obj.read()
        if len(raw) != obj.content_length:
            raise ValueError("Incomplete image")
    else:
        image = directory / "pictures" / name
        if image.is_symlink() or image.stat().st_size > storage.LIMIT:
            raise ValueError("Invalid local file")
        raw = image.read_bytes()
    if raw[:4] != b"RIFF" or raw[8:12] != b"WEBP":
        raise ValueError("Invalid WebP")
    return raw


def write_bundle(directory, dest, read_data, stamp):
    def encode(data):
        return json.dumps(data, ensure_ascii=False, indent=2).encode()

    with tempfile.TemporaryDirectory() as tmp, ZipFile(dest, "w", ZIP_DEFLATED) as archive:
        database = Path(tmp) / "menu.db"
        data = snapshot(directory, database, read_data)
        archive.write(database, "menu.db")
        archive.writestr("menu.json", encode(data))
        names = sorted({d["image"] for d in data["dishes"] if d["image"]})
        images = []
        for name in names:
            try:
                raw = image_bytes(directory, name)
            except Exception:
                dish = next(d for d in data["dishes"] if d["image"] == name)
                raise HTTPException(
                    502,
                    f"「{dish['name']}」图片读取失败，未生成不完整的压缩包。请检查图片和存储权限。",
                ) from None
            archive.writestr("pictures/" + name, raw)
            images.append(dict(name=name, bytes=len(raw), sha256=sha256(raw).hexdigest()))
        for source_name in ("Art.tsx", "DishIllustration.tsx", "Photo.tsx"):
            art = ROOT / "src" / source_name
            if art.is_file():
                archive.write(art, "illustrations/" + source_name)
        manifest = dict(
            version=1,
            exportedAt=stamp.isoformat(),
            counts={key: len(data[key]) for key in data},
            orders=sum(len(m["orders"]) for m in data["meals"]),
            images=images,
            notes=[
                "订单包含客人的昵称、留言和偏好。请妥善保管此包。",
                "SQLite 副本剔除了会话并重置邀请链接和防重复提交凭据。生产数据库不变。",
                "恢复前检查未发送的邮件队列，防止重复发送。图片位于 pictures/，内置插画按 art 编号显示。",
            ],
        )
        archive.writestr("manifest.json", encode(manifest))


def download_archive(directory, read_data):
    if not lock.acquire(blocking=False):
        raise HTTPException(409, "正在打包，请稍后重试")
    try:
        stream = tempfile.TemporaryFile()
        try:
            now = datetime.now(timezone.utc)
            write_bundle(directory, stream, read_data, now)
            size = stream.tell()
            stream.seek(0)
            name = now.strftime("menu-%Y%m%d-%H%M%S.zip")
            return StreamingResponse(
                iter(lambda: stream.read(65536), b""),
                media_type="application/zip",
                headers={
                    "Content-Disposition": f'attachment; filename="{name}"',
                    "Content-Length": str(size),
                },
                background=BackgroundTask(stream.close),
            )
        except BaseException:
            stream.close()
            raise
    finally:
        lock.release()
