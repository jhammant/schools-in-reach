"""deploy/railway/deploy.sh refuses a checkout that would take the live site back. Local git repositories; Railway is stubbed."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "deploy/railway/deploy.sh"


class DeployGuardTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        binaries = self.root / "bin"
        binaries.mkdir()
        self.log = self.root / "calls"
        for name in ("python3", "rsync", "railway"):
            stub = binaries / name
            stub.write_text(f'#!/bin/sh\necho {name} >> "{self.log}"\n')
            stub.chmod(0o755)
        self.environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_") and key not in ("INDEXNOW_KEY", "DEPLOY_ANY_CHECKOUT")}
        self.environment.update(
            PATH=str(binaries) + os.pathsep + os.environ["PATH"], GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
            GIT_AUTHOR_NAME="Test", GIT_AUTHOR_EMAIL="test@example.org", GIT_COMMITTER_NAME="Test", GIT_COMMITTER_EMAIL="test@example.org")
        self.git(self.root, "init", "--quiet", "--bare", "--initial-branch=main", "origin.git")
        self.checkout = self.clone("checkout")
        for name, text in {"deploy/railway/deploy.sh": SCRIPT.read_text(), "site/index.html": "one", "pipeline/build.py": "one", "README.md": "one", ".gitignore": "site/data/\n"}.items():
            path = self.checkout / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        self.commit(self.checkout)
        self.git(self.checkout, "push", "--quiet", "origin", "HEAD:main")

    def git(self, folder, *arguments):
        subprocess.run(["git", "-C", str(folder), *arguments], env=self.environment, check=True, capture_output=True, text=True)

    def clone(self, name):
        self.git(self.root, "clone", "--quiet", "origin.git", name)
        return self.root / name

    def commit(self, folder):
        self.git(folder, "add", "-A")
        self.git(folder, "commit", "--quiet", "-m", "change")

    def move_main_on(self):
        """Someone else merges to main; self.checkout has not fetched it."""
        other = self.clone("other")
        (other / "site/index.html").write_text("two")
        self.commit(other)
        self.git(other, "push", "--quiet", "origin", "HEAD:main")

    def deploy(self, **extra):
        self.log.unlink(missing_ok=True)
        result = subprocess.run(["bash", str(self.checkout / "deploy/railway/deploy.sh")], env={**self.environment, **extra}, text=True, capture_output=True, timeout=30)
        return result, self.log.read_text().split() if self.log.exists() else []

    def assert_refused(self, message):
        result, calls = self.deploy()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stderr)
        self.assertEqual(calls, [], "Nothing may be built or shipped")

    def assert_shipped(self, **extra):
        result, calls = self.deploy(**extra)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls[-1], "railway")

    def test_current_main_is_deployed_with_its_generated_data(self):
        (self.checkout / "site/data").mkdir()
        (self.checkout / "site/data/england.json").write_text("{}")
        self.assert_shipped()

    def test_a_branch_on_top_of_main_is_deployed(self):
        (self.checkout / "site/index.html").write_text("newer")
        self.commit(self.checkout)
        self.assert_shipped()

    def test_a_checkout_behind_main_is_refused_even_before_it_has_fetched(self):
        self.move_main_on()
        self.assert_refused("missing 1 commit(s) from origin/main")

    def test_uncommitted_changes_to_what_ships_are_refused(self):
        for name in ("site/index.html", "pipeline/build.py", "deploy/new.conf"):
            with self.subTest(file=name):
                path = self.checkout / name
                before = path.read_text() if path.exists() else None
                path.write_text("changed")
                self.assert_refused(name)
                path.unlink() if before is None else path.write_text(before)
        (self.checkout / "README.md").write_text("changed")
        self.assert_shipped()

    def test_an_unreachable_origin_is_refused(self):
        self.git(self.checkout, "remote", "set-url", "origin", str(self.root / "gone.git"))
        self.assert_refused("could not fetch origin/main")

    def test_the_override_deploys_anyway(self):
        self.move_main_on()
        (self.checkout / "site/index.html").write_text("changed")
        self.assert_shipped(DEPLOY_ANY_CHECKOUT="1")


if __name__ == "__main__":
    unittest.main()
