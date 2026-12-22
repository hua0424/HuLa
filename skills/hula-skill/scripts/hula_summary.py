#!/usr/bin/env python3
import argparse
import sys
from pathlib import Path


def find_repo_root(start: Path) -> Path | None:
    for path in [start] + list(start.parents):
        if (path / "package.json").exists() and (path / "src").exists():
            return path
    return None


def list_views(root: Path) -> list[Path]:
    views_dir = root / "src" / "views"
    if not views_dir.exists():
        return []
    return sorted(views_dir.rglob("*.vue"), key=lambda path: path.as_posix())


def list_components(root: Path) -> list[Path]:
    components_dir = root / "src" / "components"
    if not components_dir.exists():
        return []
    return sorted(components_dir.rglob("*.vue"), key=lambda path: path.as_posix())


def list_stores(root: Path) -> list[Path]:
    store_paths: list[Path] = []
    for rel in (Path("src") / "stores", Path("src") / "core" / "stores"):
        stores_dir = root / rel
        if stores_dir.exists():
            store_paths.extend(stores_dir.glob("*.ts"))
    return sorted(store_paths, key=lambda path: path.as_posix())


def list_platform_ports(root: Path) -> list[Path]:
    platform_dir = root / "src" / "platform"
    if not platform_dir.exists():
        return []
    return sorted(platform_dir.rglob("*.ts"), key=lambda path: path.as_posix())


def print_paths(paths: list[Path], root: Path) -> None:
    for path in paths:
        print(path.relative_to(root).as_posix())


def main() -> int:
    parser = argparse.ArgumentParser(description="Summarize HuLa frontend layout.")
    parser.add_argument("--root", help="Repo root (defaults to auto-detect).")
    parser.add_argument("--views", action="store_true", help="List view files.")
    parser.add_argument("--components", action="store_true", help="List component files.")
    parser.add_argument("--stores", action="store_true", help="List store files.")
    parser.add_argument("--platform", action="store_true", help="List platform port files.")
    parser.add_argument("--summary", action="store_true", help="Print counts summary.")
    args = parser.parse_args()

    root = Path(args.root).resolve() if args.root else find_repo_root(Path(__file__).resolve())
    if not root:
        print("ERROR: Could not locate repo root (missing package.json).", file=sys.stderr)
        return 1

    if not (args.views or args.components or args.stores or args.platform or args.summary):
        args.summary = True

    views = list_views(root)
    components = list_components(root)
    stores = list_stores(root)
    platform_ports = list_platform_ports(root)

    if args.summary:
        print(f"Repo: {root}")
        print(f"Views: {len(views)}")
        print(f"Components: {len(components)}")
        print(f"Stores: {len(stores)}")
        print(f"Platform files: {len(platform_ports)}")

    if args.views:
        print("View files:")
        print_paths(views, root)

    if args.components:
        print("Component files:")
        print_paths(components, root)

    if args.stores:
        print("Store files:")
        print_paths(stores, root)

    if args.platform:
        print("Platform files:")
        print_paths(platform_ports, root)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
