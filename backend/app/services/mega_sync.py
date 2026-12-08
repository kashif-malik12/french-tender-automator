from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select

from app.config import get_settings
from app.database import SessionLocal
from app.models.db_models import TenderNotice, TenderWorkspace

logger = logging.getLogger(__name__)

MEGA_ROOT = "/Tenders"
_MEGA_LOCK = threading.Lock()
_MEGA_ERR_NOT_FOUND = 53
_MEGA_ERR_EXISTS = 54


def _slugify_title(title: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "_", title or "Tender").strip("_")
    return cleaned[:48] or "Tender"


def ensure_portal_code(ws: TenderWorkspace) -> str:
    """Ensure the workspace has a unique TRADISTER portal code like TRD-2026-0004."""
    flow = dict(ws.response_workflow or {})
    code = flow.get("portal_code")
    if not code:
        year = (ws.created_at or datetime.now(timezone.utc)).year
        code = f"TRD-{year}-{ws.id:04d}"
        flow["portal_code"] = code
        ws.response_workflow = flow
    return str(code)


def _target_mega_parent(ws: TenderWorkspace, notice: TenderNotice | None) -> str:
    flow = ws.response_workflow or {}
    if flow.get("submission") or flow.get("decision") == "reject":
        return "Past"
    if notice:
        if notice.status in {"completed", "rejected"}:
            return "Past"
        if notice.deadline_date:
            dl = notice.deadline_date
            if dl.tzinfo is None:
                dl = dl.replace(tzinfo=timezone.utc)
            if dl < datetime.now(timezone.utc):
                return "Past"
    return "In Progress"


def _run_mega(
    cmd: str,
    args: list[str],
    ok_codes: tuple[int, ...] = (0,),
    timeout: int = 120,
) -> subprocess.CompletedProcess[str] | None:
    if not shutil.which(cmd):
        logger.debug("%s binary not available; skipping Mega sync.", cmd)
        return None
    try:
        res = subprocess.run(
            [cmd, *args],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        if res.returncode not in ok_codes:
            logger.warning(
                "%s %s failed (%s): %s",
                cmd,
                " ".join(args),
                res.returncode,
                (res.stderr or res.stdout).strip(),
            )
            return None
        return res
    except Exception as exc:
        logger.warning("%s execution error: %s", cmd, exc)
        return None


def _ensure_mega_session() -> bool:
    if not shutil.which("mega-put"):
        logger.debug("megacmd binaries not available; skipping Mega sync.")
        return False
    who = _run_mega("mega-whoami", [], ok_codes=(0, 52, 53, 54, 1), timeout=20)
    if who is not None and who.returncode == 0:
        return True

    session = os.environ.get("MEGA_SESSION", "").strip()
    if not session:
        for candidate in (Path("/etc/mega-session"), Path.home() / ".megaCmd" / "session"):
            if candidate.is_file():
                session = candidate.read_text(encoding="utf-8").strip()
                if session:
                    break
    if not session:
        logger.warning("MEGAcmd session not configured; cannot log into Mega.")
        return False

    login = _run_mega("mega-login", [session], ok_codes=(0,), timeout=30)
    return login is not None


def _mega_mkdir_p(remote_dir: str) -> bool:
    return _run_mega("mega-mkdir", ["-p", remote_dir], ok_codes=(0, _MEGA_ERR_EXISTS)) is not None


def _mega_exists(remote_path: str) -> bool:
    res = _run_mega("mega-ls", [remote_path], ok_codes=(0, _MEGA_ERR_NOT_FOUND), timeout=30)
    return res is not None and res.returncode == 0


def _mega_list_names(remote_dir: str) -> set[str]:
    res = _run_mega("mega-ls", [remote_dir], ok_codes=(0, _MEGA_ERR_NOT_FOUND), timeout=30)
    if res is None or res.returncode != 0:
        return set()
    names: set[str] = set()
    header = f"{remote_dir}:"
    for raw in res.stdout.splitlines():
        line = raw.strip()
        if not line or line == header:
            continue
        names.add(line)
    return names


def _mega_upload_dir_ignore_existing(local_dir: Path, remote_dir: str) -> None:
    """Upload files from local_dir into remote_dir, skipping names already present."""
    if not _mega_mkdir_p(remote_dir):
        return
    existing = _mega_list_names(remote_dir)
    to_upload: list[str] = []
    subdirs: list[Path] = []
    for entry in sorted(local_dir.iterdir(), key=lambda p: p.name):
        if entry.is_file():
            if entry.name not in existing:
                to_upload.append(str(entry))
        elif entry.is_dir():
            subdirs.append(entry)

    if to_upload:
        _run_mega("mega-put", ["-c", *to_upload, f"{remote_dir}/"], timeout=300)

    for subdir in subdirs:
        _mega_upload_dir_ignore_existing(subdir, f"{remote_dir}/{subdir.name}")


def sync_workspace_to_mega(workspace_id: int) -> None:
    """Create/move the tender folder on Mega and copy DCE + response files into it."""
    db = SessionLocal()
    try:
        ws = db.get(TenderWorkspace, workspace_id)
        if not ws:
            return
        notice = db.get(TenderNotice, ws.tender_notice_id) if ws.tender_notice_id else None
        if notice and notice.status not in {"in_progress", "completed", "rejected"} and not ws.dce_files:
            return

        code = ensure_portal_code(ws)
        flow = dict(ws.response_workflow or {})
        folder_name = flow.get("mega_folder_name") or f"{code}_{_slugify_title(ws.title)}"
        target_parent = _target_mega_parent(ws, notice)
        prev_parent = flow.get("mega_parent")

        target_parent_remote = f"{MEGA_ROOT}/{target_parent}"
        target_remote = f"{target_parent_remote}/{folder_name}"

        with _MEGA_LOCK:
            if not _ensure_mega_session():
                return

            if prev_parent and prev_parent != target_parent:
                prev_remote = f"{MEGA_ROOT}/{prev_parent}/{folder_name}"
                if _mega_exists(prev_remote):
                    _mega_mkdir_p(target_parent_remote)
                    _run_mega("mega-mv", [prev_remote, target_remote])

            _mega_mkdir_p(target_remote)

            settings = get_settings()
            dce_dir = Path(settings.dce_dir) / f"ws_{ws.id}"
            if dce_dir.exists():
                clean_files: dict[str, Path] = {}
                for p in sorted(dce_dir.iterdir(), key=lambda x: x.stat().st_mtime):
                    if not p.is_file():
                        continue
                    clean_name = re.sub(r"^[0-9a-f]{8}_", "", p.name)
                    clean_files[clean_name] = p
                if clean_files:
                    with tempfile.TemporaryDirectory() as tmpdir:
                        for cname, src in clean_files.items():
                            shutil.copy2(src, Path(tmpdir) / cname)
                        _mega_upload_dir_ignore_existing(Path(tmpdir), f"{target_remote}/DCE")

            resp_dir = Path(settings.dce_dir) / f"ws_{ws.id}" / "response"
            if resp_dir.exists() and any(resp_dir.iterdir()):
                _mega_upload_dir_ignore_existing(resp_dir, f"{target_remote}/Response")

        flow["portal_code"] = code
        flow["mega_folder_name"] = folder_name
        flow["mega_parent"] = target_parent
        ws.response_workflow = flow
        db.commit()
    except Exception as exc:
        logger.warning("Mega sync failed for workspace %s: %s", workspace_id, exc)
        db.rollback()
    finally:
        db.close()


def sync_workspace_to_mega_async(workspace_id: int) -> None:
    """Trigger Mega sync in a background daemon thread."""
    t = threading.Thread(target=sync_workspace_to_mega, args=(workspace_id,), daemon=True)
    t.start()


def sync_all_workspaces_to_mega() -> int:
    """Ensure all active/completed/expired workspaces are in the right Mega folder."""
    db = SessionLocal()
    try:
        ids = list(
            db.execute(select(TenderWorkspace.id).order_by(TenderWorkspace.id.asc())).scalars().all()
        )
    finally:
        db.close()
    for wid in ids:
        sync_workspace_to_mega(wid)
    return len(ids)
