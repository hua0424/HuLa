#!/usr/bin/env python3
import argparse
import re
import sys
from pathlib import Path


FN_RE = re.compile(r"\bfn\s+([A-Za-z0-9_]+)\b")
INVOKE_CALL_RE = re.compile(
    r"\b(?:invoke|callScoped)\s*(?:<[^()]*>)?\s*\(\s*(['\"])([^'\"]+)\1"
)


def find_repo_root(start: Path) -> Path | None:
    for path in [start] + list(start.parents):
        if (path / "package.json").exists() and (path / "src").exists():
            return path
    return None


def scan_rust_commands(root: Path) -> list[tuple[str, Path, int]]:
    src_dir = root / "src-tauri" / "src"
    if not src_dir.exists():
        return []
    results: list[tuple[str, Path, int]] = []
    for rust_file in sorted(src_dir.rglob("*.rs"), key=lambda p: p.as_posix()):
        lines = rust_file.read_text(encoding="utf-8", errors="ignore").splitlines()
        idx = 0
        while idx < len(lines):
            if "#[tauri::command]" in lines[idx]:
                seek = idx + 1
                while seek < len(lines):
                    match = FN_RE.search(lines[seek])
                    if match:
                        results.append((match.group(1), rust_file, seek + 1))
                        break
                    seek += 1
                idx = seek
            idx += 1
    return results


def scan_invoke_usage(root: Path, include_tests: bool = False) -> list[tuple[str, Path, int]]:
    src_dir = root / "src"
    if not src_dir.exists():
        return []
    hits: list[tuple[str, Path, int]] = []
    for src_file in sorted(src_dir.rglob("*"), key=lambda p: p.as_posix()):
        if not src_file.is_file() or src_file.suffix not in {".ts", ".vue"}:
            continue
        if not include_tests and "__tests__" in src_file.parts:
            continue
        lines = src_file.read_text(encoding="utf-8", errors="ignore").splitlines()
        for line_idx, line in enumerate(lines, start=1):
            for match in INVOKE_CALL_RE.finditer(line):
                hits.append((match.group(2), src_file, line_idx))
    return hits


def print_hits(title: str, hits: list[tuple[str, Path, int]], root: Path, detail: bool) -> None:
    unique = sorted({name for name, _, _ in hits})
    print(f"{title}: {len(unique)}")
    if detail:
        for name, path, line in hits:
            print(f"{name}\t{path.relative_to(root).as_posix()}:{line}")
    else:
        for name in unique:
            print(name)


def main() -> int:
    parser = argparse.ArgumentParser(description="List Tauri commands and frontend invoke usage.")
    parser.add_argument("--root", help="Repo root (defaults to auto-detect).")
    parser.add_argument("--rust", action="store_true", help="List Rust #[tauri::command] functions.")
    parser.add_argument("--invoke", action="store_true", help="List frontend invoke usage.")
    parser.add_argument("--include-tests", action="store_true", help="Include src/__tests__ when scanning invokes.")
    parser.add_argument("--detail", action="store_true", help="Include file and line details.")
    args = parser.parse_args()

    root = Path(args.root).resolve() if args.root else find_repo_root(Path(__file__).resolve())
    if not root:
        print("ERROR: Could not locate repo root (missing package.json).", file=sys.stderr)
        return 1

    if not (args.rust or args.invoke):
        args.rust = True
        args.invoke = True

    if args.rust:
        rust_hits = scan_rust_commands(root)
        print_hits("Rust commands", rust_hits, root, args.detail)

    if args.invoke:
        invoke_hits = scan_invoke_usage(root, include_tests=args.include_tests)
        print_hits("Frontend invoke commands", invoke_hits, root, args.detail)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
