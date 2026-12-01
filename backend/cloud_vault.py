"""
Host Cloud Vault Manager (`backend/cloud_vault.py`)
- For the Host user (`host`), all literature files in `library/` (paper.json, source.pdf,
  cropped images, annotations, chat history) are stored in and automatically synchronized with
  a dedicated PRIVATE GitHub Cloud Repository (`scilit-cloud-vault`, strictly `--private`).
- Automatically splits any individual file > 90 MB into `<filename>.part000` chunks so large PDFs
  or supplementary videos never hit GitHub's 100 MB single-file limit, and reassembles on pull.
- Debounced non-blocking background sync so UI operations remain instantaneous.
"""

import os
import glob
import json
import shutil
import asyncio
import subprocess
from datetime import datetime, timezone

VAULT_REPO_NAME = os.environ.get("SCILIT_CLOUD_VAULT_REPO", "scilit-cloud-vault")
MAX_SINGLE_FILE_BYTES = 90 * 1024 * 1024  # 90 MB threshold
CHUNK_SIZE_BYTES = 45 * 1024 * 1024       # 45 MB per split part


class CloudVaultManager:
    def __init__(self, library_dir: str):
        self.library_dir = library_dir
        self.state_file = os.path.join(os.path.dirname(library_dir), ".scilit_cloud_state.json")
        self._sync_lock = asyncio.Lock()
        self._debounce_task = None
        self.status = self._load_state()

    def _load_state(self) -> dict:
        if os.path.exists(self.state_file):
            try:
                with open(self.state_file, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                pass
        return {
            "enabled": True,
            "initialized": False,
            "repo_url": "",
            "last_synced_at": "",
            "syncing": False,
            "last_error": "",
        }

    def _save_state(self) -> None:
        try:
            with open(self.state_file, "w", encoding="utf-8") as f:
                json.dump(self.status, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

    def get_status(self) -> dict:
        return dict(self.status)

    def _split_oversized_files(self) -> list[str]:
        """Split any file > 90 MB into 45 MB parts and return relative paths to ignore in git."""
        ignored = []
        for root, _, files in os.walk(self.library_dir):
            if ".git" in root.split(os.sep):
                continue
            for fn in files:
                if ".part" in fn and fn.rsplit(".part", 1)[-1].isdigit():
                    continue
                full = os.path.join(root, fn)
                try:
                    sz = os.path.getsize(full)
                except OSError:
                    continue
                if sz > MAX_SINGLE_FILE_BYTES:
                    rel = os.path.relpath(full, self.library_dir).replace("\\", "/")
                    ignored.append(rel)
                    part_zero = f"{full}.part000"
                    if not os.path.exists(part_zero) or os.path.getmtime(full) > os.path.getmtime(part_zero):
                        for old_p in glob.glob(f"{full}.part*"):
                            try:
                                os.remove(old_p)
                            except OSError:
                                pass
                        with open(full, "rb") as src:
                            idx = 0
                            while True:
                                buf = src.read(CHUNK_SIZE_BYTES)
                                if not buf:
                                    break
                                with open(f"{full}.part{idx:03d}", "wb") as pf:
                                    pf.write(buf)
                                idx += 1
        gi_path = os.path.join(self.library_dir, ".gitignore")
        gi_lines = ["# Auto-managed oversized originals (stored via .partNNN chunks)"] + ignored
        with open(gi_path, "w", encoding="utf-8") as f:
            f.write("\n".join(gi_lines) + "\n")
        return ignored

    def _reassemble_split_files(self) -> None:
        """Reassemble `<file>.part000` chunks if original `<file>` is missing after a fresh cloud pull."""
        for root, _, files in os.walk(self.library_dir):
            if ".git" in root.split(os.sep):
                continue
            for fn in files:
                if fn.endswith(".part000"):
                    orig_name = fn[:-8]
                    orig_full = os.path.join(root, orig_name)
                    if not os.path.exists(orig_full):
                        parts = sorted(glob.glob(os.path.join(root, f"{orig_name}.part*")))
                        with open(orig_full, "wb") as out:
                            for p in parts:
                                with open(p, "rb") as pf:
                                    shutil.copyfileobj(pf, out)

    def _sync_blocking(self, pull_first: bool = False) -> dict:
        os.makedirs(self.library_dir, exist_ok=True)
        if not shutil.which("git") or not shutil.which("gh"):
            self.status["last_error"] = "未检测到 git 或 gh CLI"
            return self.status

        # Ensure git repo inside `library/`
        git_dir = os.path.join(self.library_dir, ".git")
        user_res = subprocess.run(["gh", "api", "user", "--jq", ".login"], capture_output=True, text=True)
        if user_res.returncode != 0 or not user_res.stdout.strip():
            self.status["last_error"] = "GitHub CLI 未登录"
            return self.status
        gh_user = user_res.stdout.strip()
        repo_full = f"{gh_user}/{VAULT_REPO_NAME}"
        remote_url = f"https://github.com/{repo_full}.git"

        if not os.path.isdir(git_dir):
            subprocess.run(["git", "init", "-b", "main"], cwd=self.library_dir, capture_output=True, text=True)

        # Ensure private remote repo exists on GitHub
        view_res = subprocess.run(["gh", "repo", "view", repo_full, "--json", "isPrivate,url"], capture_output=True, text=True)
        if view_res.returncode != 0:
            create_res = subprocess.run(
                ["gh", "repo", "create", VAULT_REPO_NAME, "--private", "--description", "SciLit Studio Private Cloud Vault (Host Exclusive)"],
                cwd=self.library_dir,
                capture_output=True,
                text=True,
            )
            if create_res.returncode != 0:
                self.status["last_error"] = (create_res.stderr or create_res.stdout).strip()[:200]
                return self.status

        # Ensure origin points to private vault
        rem_res = subprocess.run(["git", "remote", "get-url", "origin"], cwd=self.library_dir, capture_output=True, text=True)
        if rem_res.returncode != 0:
            subprocess.run(["git", "remote", "add", "origin", remote_url], cwd=self.library_dir, capture_output=True, text=True)
        elif rem_res.stdout.strip() != remote_url:
            subprocess.run(["git", "remote", "set-url", "origin", remote_url], cwd=self.library_dir, capture_output=True, text=True)

        if pull_first:
            subprocess.run(["git", "pull", "--rebase", "origin", "main"], cwd=self.library_dir, capture_output=True, text=True)
            self._reassemble_split_files()

        self._split_oversized_files()
        subprocess.run(["git", "add", "-A"], cwd=self.library_dir, capture_output=True, text=True)
        diff_res = subprocess.run(["git", "status", "--porcelain"], cwd=self.library_dir, capture_output=True, text=True)
        if diff_res.stdout.strip():
            ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
            subprocess.run(["git", "commit", "-m", f"cloud-sync: {ts}"], cwd=self.library_dir, capture_output=True, text=True)

        push_res = subprocess.run(["git", "push", "-u", "origin", "main"], cwd=self.library_dir, capture_output=True, text=True)
        if push_res.returncode != 0:
            # Try rebase pull then push once if remote had newer commits
            subprocess.run(["git", "pull", "--rebase", "origin", "main"], cwd=self.library_dir, capture_output=True, text=True)
            push_res = subprocess.run(["git", "push", "-u", "origin", "main"], cwd=self.library_dir, capture_output=True, text=True)
            if push_res.returncode != 0:
                self.status["last_error"] = (push_res.stderr or push_res.stdout).strip()[:220]
                return self.status

        self.status.update({
            "enabled": True,
            "initialized": True,
            "repo_url": f"https://github.com/{repo_full}",
            "last_synced_at": datetime.now(timezone.utc).isoformat(),
            "last_error": "",
        })
        self._save_state()
        return self.status

    async def sync_now(self, pull_first: bool = False) -> dict:
        async with self._sync_lock:
            self.status["syncing"] = True
            try:
                return await asyncio.to_thread(self._sync_blocking, pull_first)
            finally:
                self.status["syncing"] = False
                self._save_state()

    def schedule_sync(self, delay_sec: float = 2.5) -> None:
        if self._debounce_task and not self._debounce_task.done():
            self._debounce_task.cancel()

        async def _delayed():
            try:
                await asyncio.sleep(delay_sec)
                await self.sync_now(pull_first=False)
            except asyncio.CancelledError:
                pass
            except Exception as e:
                self.status["last_error"] = str(e)[:200]
                self._save_state()

        try:
            loop = asyncio.get_running_loop()
            self._debounce_task = loop.create_task(_delayed())
        except RuntimeError:
            pass
