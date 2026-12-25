"""deploy/money: the pre-deploy site check (check_site.py) against temp dirs, the deploy scripts against temp repos of
stubs, the page fingerprint (fingerprint.py) against a fake web, and the nginx security headers.

The Content-Security-Policy is checked against what a fixture build actually loads: every external script, stylesheet
and image in the built pages, the libraries the shipped scripts load on demand (PptxGenJS, mp4-muxer, qrcode), the
map tiles and api.postcodes.io. The policy was also exercised in Chromium against a fixture build while it was
written (the map drew its tiles, a presentation downloaded and a video was made, with no violations). It ships because
it is safe: if a page ever needs something the policy cannot allow safely, drop the CSP line from
security-headers.conf (keeping the other headers) rather than ship a policy that breaks a page.

The one inline event handler a build may still carry is the compare finder's onsubmit="return false" (build_money's
render_compare, being removed); the CSP blocks it harmlessly because app.js stops that form submitting itself.
Nothing here starts nginx or touches the network.
"""

import base64
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from urllib.parse import urljoin, urlsplit

from pipeline.money import pta_accounts_view, pta_crawl

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy" / "money"
ASSETS = ROOT / "pipeline" / "money" / "assets"


def load_script(name):
    spec = importlib.util.spec_from_file_location(name, DEPLOY / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check_site, fingerprint = load_script("check_site"), load_script("fingerprint")


def headers_conf():
    """{header: value} from security-headers.conf's add_header lines."""
    text = (DEPLOY / "security-headers.conf").read_text(encoding="utf-8")
    return {k: v.strip('"') for k, v in re.findall(r'^add_header ([\w-]+) (".*?"|\S+) always;$', text, re.M)}


def parse_csp(value):
    """{directive: [sources]}."""
    out = {}
    for part in value.split(";"):
        words = part.split()
        if words:
            out[words[0]] = words[1:]
    return out


def allows(sources, url):
    """Does a CSP source list allow url (an absolute https:, data: or blob: URL)? Host sources match any path; a path
    ending in '/' matches everything under it; any other path matches exactly."""
    u = urlsplit(url)
    for s in sources:
        if s in (f"{u.scheme}:",):
            return True
        if not s.startswith("https://"):
            continue
        su = urlsplit(s)
        if u.scheme != "https" or su.netloc != u.netloc:
            continue
        if su.path in ("", "/") or (su.path.endswith("/") and u.path.startswith(su.path)) or u.path == su.path:
            return True
    return False


def make_site(root, postcodes=2_000, extra=()):
    """A temp site_money with that many postcode district files (N16 and E8 among them) and extra relative files."""
    folder = root / "data" / "postcodes"
    folder.mkdir(parents=True)
    names = ["N16", "E8"] + [f"ZZ{i}" for i in range(max(0, postcodes - 2))]
    for name in names[:postcodes]:
        (folder / f"{name}.json").write_text("{}", encoding="utf-8")
    for rel in extra:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text("x", encoding="utf-8")
    return root


class PostcodeCheckTest(unittest.TestCase):
    def test_enough_districts_with_n16_and_e8_pass(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Arrange
            site = make_site(Path(tmp), 2_000)
            # Act / Assert
            self.assertEqual(check_site.postcode_problems(site), [])

    def test_too_few_districts_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Arrange
            site = make_site(Path(tmp), 1_999)
            # Act
            problems = check_site.postcode_problems(site)
            # Assert
            self.assertEqual(problems, ["only 1,999 postcode district files in data/postcodes/ (need 2,000)"])

    def test_missing_n16_or_e8_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Arrange
            site = make_site(Path(tmp), 2_100)
            (site / "data/postcodes/E8.json").unlink()
            # Act
            problems = check_site.postcode_problems(site)
            # Assert
            self.assertEqual(problems, ["data/postcodes/ lacks E8.json"])

    def test_no_postcode_folder_fails_both_ways(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Act
            problems = check_site.postcode_problems(Path(tmp))
            # Assert
            self.assertEqual(len(problems), 2)
            self.assertIn("N16.json, E8.json", problems[1])


class SiteCheckTest(unittest.TestCase):
    """check_site.main as deploy.sh runs it: exit 0 for a good site, 1 with every problem listed for a bad one."""

    def run_main(self, site):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = check_site.main(["check_site.py", str(site)])
        return code, out.getvalue(), err.getvalue()

    def good_site(self, root):
        reads = sorted(check_site.reads(ASSETS))
        files = [g.replace("*", "x") for g in reads if not g.startswith("data/postcodes/")] + [f"assets/{name}" for name in check_site.SCRIPTS]
        site = make_site(root, 2_000, files)
        for name in check_site.SCRIPTS:
            (site / "assets" / name).write_text((ASSETS / name).read_text(encoding="utf-8"), encoding="utf-8")
        return site

    def test_a_complete_site_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Arrange
            site = self.good_site(Path(tmp))
            # Act
            code, out, err = self.run_main(site)
            # Assert
            self.assertEqual((code, err), (0, ""))
            self.assertIn("2,000 postcode districts", out)

    def test_apple_double_files_and_a_missing_read_fail_the_deploy(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Arrange
            site = self.good_site(Path(tmp))
            (site / "data/s/._x.json").write_text("junk", encoding="utf-8")
            (site / "data/wrapped/context.json").unlink()
            # Act
            code, _, err = self.run_main(site)
            # Assert
            self.assertEqual(code, 1)
            self.assertTrue(err.startswith("Deploy aborted: "))
            self.assertIn("nothing matches /data/wrapped/context.json, which wrapped.js reads", err)
            self.assertIn("1 macOS '._*' files (first: data/s/._x.json)", err)
            self.assertEqual(check_site.apple_double(site), ["data/s/._x.json"])

    def test_wrong_arguments(self):
        # Act
        with redirect_stderr(io.StringIO()):
            code = check_site.main(["check_site.py"])
        # Assert
        self.assertEqual(code, 2)


class DeployScriptTest(unittest.TestCase):
    def test_deploy_runs_the_site_check_before_packing(self):
        # Arrange
        script = (DEPLOY / "deploy.sh").read_text(encoding="utf-8")
        # Assert
        self.assertIn("set -euo pipefail", script)
        call = script.index('python3 "$HERE/check_site.py" "$REPO/site_money"')
        self.assertLess(script.index("python3 -m pipeline.money.build_money"), call)
        self.assertLess(call, script.index("zstd -q -19"))
        self.assertIn("COPYFILE_DISABLE=1 tar cf -", script)

    def test_dockerfile_installs_the_headers_where_the_template_includes_them(self):
        # Arrange
        docker = (DEPLOY / "Dockerfile").read_text(encoding="utf-8")
        template = (DEPLOY / "nginx.conf.template").read_text(encoding="utf-8")
        # Assert
        self.assertIn("COPY security-headers.conf /etc/nginx/snippets/security-headers.conf", docker)
        self.assertIn("include /etc/nginx/snippets/security-headers.conf;", template)


class MorningDeployTest(unittest.TestCase):
    """morning_deploy.sh, copied into a temp git repo whose pta, pta_accounts, pytest and deploy.sh are stubs that log
    their name to calls.log. The deploy stub leaves an archive beside itself, as the real one does. Only pta_crawl.py
    (with its data folder pointed at the temp repo) and pta_accounts_view.py are the real modules."""

    LIVE = str(pta_crawl.MAIN)   # no test may write there
    NO_NEWS = "no new parents' association data since the last deploy"
    PTA_STUB = """
import argparse, json, sys
from pathlib import Path
root = Path(__file__).resolve().parents[2]
cache = root / "pipeline/.cache/money"
if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=cache / "pta.json")
    parser.add_argument("--report", type=Path, default=root / "pipeline/money/REPORT_pta.md")
    args = parser.parse_args()
    with open(root.parent / "calls.log", "a") as calls: calls.write("pta\\n")
    if (root.parent / "pta_fails").exists(): sys.exit("no register")
    crawl = json.loads((args.out.parent / "pta_crawl.json").read_text())["schools"]
    args.out.write_text(json.dumps({"generated": "today", "schools": {"100001": [{"charity_number": 1}], **crawl}}))
    args.report.write_text("rewritten")
"""

    ACCOUNTS = {"spot_check": {"n": 10, "wrong": 0},
                "1": {"extracted": True, "facts": {}, "source_url": f"https://{pta_accounts_view.REGISTER_HOST}/1"},
                "2": {"status": "no accounts online", "checked": "2026-11-17T02:00:00"}}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.repo = self.root / "repo"
        self.archive = self.repo / "deploy/money/site.tar.zst"
        self.cache = self.repo / "pipeline/.cache/money"
        self.mark, self.lock = self.cache / "last_deploy", self.cache / "deploy.lock"
        for folder in (self.cache, self.repo / "pipeline/money", self.repo / "deploy/money", self.repo / "tests"):
            folder.mkdir(parents=True, exist_ok=True)
        crawl = (ROOT / "pipeline/money/pta_crawl.py").read_text(encoding="utf-8").replace(self.LIVE, str(self.repo))
        self.assertIn(f'MAIN = Path("{self.repo}")', crawl)
        note = "import sys; from pathlib import Path; open(Path(__file__).resolve().parents[{}] / 'calls.log', 'a').write('{}\\n')\n"
        for rel, text in {
                "pipeline/money/__init__.py": "", "pipeline/money/pta_crawl.py": crawl, "pipeline/money/pta.py": self.PTA_STUB,
                "pipeline/money/pta_accounts.py": note.format(3, "reverify"),
                "pipeline/money/REPORT_pta.md": "the tracked report",
                "pytest.py": note.format(1, "tests") + "hook = Path(__file__).resolve().parents[1] / 'during_tests.sh'\n"
                             "import subprocess; hook.exists() and subprocess.run(['/bin/bash', hook], check=True)\n",
                "deploy/money/deploy.sh": '#!/bin/bash\necho deploy >>"$(dirname "$0")/../../../calls.log"\n'
                                          'echo site >"$(dirname "$0")/site.tar.zst"\n',
                ".gitignore": "pipeline/.cache/\n__pycache__/\ndeploy/money/site.tar.zst\n"}.items():
            (self.repo / rel).write_text(text, encoding="utf-8")
        shutil.copy(DEPLOY / "morning_deploy.sh", self.repo / "deploy/money/morning_deploy.sh")
        shutil.copy(ROOT / "pipeline/money/pta_accounts_view.py", self.repo / "pipeline/money/pta_accounts_view.py")
        for name in ("deploy.sh", "morning_deploy.sh"):
            (self.repo / "deploy/money" / name).chmod(0o755)
        self.git("init", "-q", "-b", "work")
        self.git("add", ".")
        self.commit("first")
        self.fill(self.cache)

    def env(self, **extra):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("MONEY_", "GIT_", "PYTHON"))}
        return {**env, "GIT_CONFIG_GLOBAL": os.devnull, "PYTHONDONTWRITEBYTECODE": "1", **extra}

    def git(self, *args, cwd=None):
        return subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org", *args], cwd=cwd or self.repo,
                              env=self.env(), check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, message, cwd=None):
        self.git("commit", "-q", "--allow-empty", "-m", message, cwd=cwd)
        return self.git("rev-parse", "HEAD", cwd=cwd)

    def fill(self, cache):
        """Yesterday's data: one matched school, read accounts, and a crawl journal whose finds are not merged yet."""
        for name, data in {"pta.json": {"generated": "yesterday", "schools": {"100001": [{"charity_number": 1}]}},
                           "pta_accounts.json": self.ACCOUNTS}.items():
            (cache / name).write_text(json.dumps(data), encoding="utf-8")
            os.utime(cache / name, (time.time() - 86_400,) * 2)
        self.crawl_finds("130932", cache)

    def crawl_finds(self, urn, cache=None):
        line = {"urn": urn, "outcome": "hit", "hits": [{"charity_number": int(urn)}], "review": []}
        with open((cache or self.cache) / "pta_crawl.results.jsonl", "a", encoding="utf-8") as journal:
            journal.write(json.dumps(line) + "\n")

    def write_accounts(self, number, **changes):
        doc = dict(self.ACCOUNTS, **{number: dict(self.ACCOUNTS[number], **changes)})
        (self.cache / "pta_accounts.json").write_text(json.dumps(doc), encoding="utf-8")

    def age_files(self):
        """A day passes: the cache and the deployed archive are a day older, in the same order. (Bash compares whole
        seconds, so without it a merge could look no older than the finds of the next run.)"""
        for path in [*self.cache.iterdir(), *([self.archive] if self.archive.exists() else [])]:
            then = path.stat().st_mtime - 86_400
            os.utime(path, (then, then))

    def morning(self, **extra):
        """One run: (exit code, its log, the stubs it called)."""
        calls = self.root / "calls.log"
        calls.unlink(missing_ok=True)
        done = subprocess.run([str(self.repo / "deploy/money/morning_deploy.sh")], env=self.env(**extra), timeout=300,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        return done.returncode, done.stdout, calls.read_text().split() if calls.exists() else []

    def test_a_second_run_with_no_new_data_stops_before_the_tests_and_the_deploy(self):
        # Arrange: an empty marker, as the script used to leave it, deploys once
        self.mark.touch()
        first = self.morning()
        self.age_files()
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((first[0], first[2]), (0, ["pta", "reverify", "tests", "deploy"]), first[1])
        self.assertEqual((code, calls), (0, []), log)
        self.assertIn(self.NO_NEWS, log)
        self.assertFalse(self.lock.exists())

    def test_files_rewritten_with_the_same_content_are_not_deployed(self):
        # Arrange: pta.py and the accounts reader ran again and found nothing new
        self.morning()
        self.age_files()
        pta = json.loads((self.cache / "pta.json").read_text())
        (self.cache / "pta.json").write_text(json.dumps(dict(pta, generated="tomorrow"), indent=1), encoding="utf-8")
        (self.cache / "pta_accounts.json").touch()
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls), (0, []), log)
        self.assertIn(self.NO_NEWS, log)

    def test_a_recheck_that_finds_no_accounts_is_not_deployed(self):
        # Arrange: the nightly reader looked an association up again; the site never shows such a record
        self.morning()
        self.age_files()
        self.write_accounts("2", checked="2026-12-22T02:00:00")
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls), (0, []), log)
        self.assertIn(self.NO_NEWS, log)

    def test_new_crawl_finds_and_new_accounts_are_deployed(self):
        # Arrange
        self.morning()
        self.age_files()
        # Act
        self.crawl_finds("130933")
        found = self.morning()
        self.write_accounts("1", facts={"fair": 500})
        read = self.morning()
        # Assert
        self.assertEqual(found[2], ["pta", "reverify", "tests", "deploy"], found[1])
        self.assertIn("130933", json.loads((self.cache / "pta.json").read_text())["schools"])
        self.assertEqual(read[2], ["reverify", "tests", "deploy"], read[1])

    def test_a_merge_that_fails_is_tried_again_the_next_morning(self):
        # Arrange
        self.morning()
        self.age_files()
        self.crawl_finds("130933")
        (self.root / "pta_fails").touch()
        failed = self.morning()
        (self.root / "pta_fails").unlink()
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual(failed[2], ["pta"], failed[1])
        self.assertEqual((code, calls), (0, ["pta", "reverify", "tests", "deploy"]), log)

    def test_unreadable_data_is_not_deployed(self):
        # Arrange
        self.morning()
        (self.cache / "pta_accounts.json").write_text('{"1": ', encoding="utf-8")
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls), (1, []), log)
        self.assertIn("cannot read", log)

    def test_the_tracked_report_is_left_alone(self):
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls[0]), (0, "pta"), log)
        self.assertEqual((self.repo / "pipeline/money/REPORT_pta.md").read_text(), "the tracked report")
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual((self.cache / "REPORT_pta.md").read_text(), "rewritten")

    def test_a_lock_whose_process_is_gone_is_taken_over(self):
        # Arrange
        gone = subprocess.Popen(["/usr/bin/true"])
        gone.wait()
        self.lock.mkdir()
        (self.lock / "pid").write_text(f"{gone.pid}\n")
        # Act
        code, log, calls = self.morning(MONEY_DEPLOY_LOCK_WAIT="0")
        # Assert
        self.assertEqual((code, calls[-1:]), (0, ["deploy"]), log)
        self.assertIn("taking over", log)
        self.assertFalse(self.lock.exists())

    def test_a_lock_that_is_too_old_is_taken_over(self):
        for name, pid, hours in (("a live process", os.getpid(), 3), ("no process named", None, 1)):
            with self.subTest(name):
                # Arrange
                self.mark.unlink(missing_ok=True)
                self.lock.mkdir()
                if pid:
                    (self.lock / "pid").write_text(f"{pid}\n")
                os.utime(self.lock, (time.time() - hours * 3_600 - 100,) * 2)
                # Act
                code, log, calls = self.morning(MONEY_DEPLOY_LOCK_WAIT="0")
                # Assert
                self.assertEqual((code, calls[-1:]), (0, ["deploy"]), log)

    def test_a_live_lock_makes_the_job_give_up_and_stays(self):
        for name, pid, hours in (("a live process", os.getpid(), 0), ("a slow deploy", os.getpid(), 2.9),
                                 ("no process named", None, 0)):
            with self.subTest(name):
                # Arrange
                shutil.rmtree(self.lock, ignore_errors=True)
                self.lock.mkdir()
                if pid:
                    (self.lock / "pid").write_text(f"{pid}\n")
                os.utime(self.lock, (time.time() - hours * 3_600,) * 2)
                # Act
                code, log, calls = self.morning(MONEY_DEPLOY_LOCK_WAIT="1")
                # Assert
                self.assertEqual((code, calls), (1, []), log)
                self.assertIn("gave up", log)
                self.assertTrue(self.lock.exists())

    def test_two_runs_that_find_the_same_stale_lock_do_not_both_take_it(self):
        # Arrange: a crash left a lock. The first run stops just before it removes that lock, for as long as the second
        # needs to find it stale, take it over and get as far as the tests (3 s when the second is kept out).
        self.lock.mkdir()
        (self.lock / "pid").write_text("999999\n")
        reached, taken = self.root / "reached", self.root / "taken"
        (self.root / "during_tests.sh").write_text(f"touch '{taken}'; sleep 3\n")
        shim = self.root / "home/.local/bin/rm"
        shim.parent.mkdir(parents=True)
        shim.write_text(f"#!/bin/bash\ntouch '{reached}'\n"
                        f"for _ in $(seq 30); do [ -e '{taken}' ] && break; sleep 0.1; done\nexec /bin/rm \"$@\"\n")
        shim.chmod(0o755)
        script = [str(self.repo / "deploy/money/morning_deploy.sh")]
        first = subprocess.Popen(script, env=self.env(HOME=str(self.root / "home"), MONEY_DEPLOY_LOCK_WAIT="0"),
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        limit = time.time() + 30
        while not reached.exists() and time.time() < limit:
            time.sleep(0.05)
        # Act
        second = subprocess.run(script, env=self.env(MONEY_DEPLOY_LOCK_WAIT="0"), timeout=300, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True)
        log, _ = first.communicate(timeout=300)
        # Assert
        self.assertEqual(sorted([first.returncode, second.returncode]), [0, 1], log + second.stdout)
        self.assertEqual((self.root / "calls.log").read_text().split().count("deploy"), 1)

    def deploy_by_hand(self, repo=None):
        """deploy.sh without the morning job. The upload that follows the archive takes time: git and Bash compare whole
        seconds, so a checkout switched back in the archive's own second would look switched before it."""
        subprocess.run([str((repo or self.repo) / "deploy/money/deploy.sh")], env=self.env(), check=True)
        time.sleep(1.1)

    def test_a_checkout_without_a_commit_deployed_by_hand_is_refused(self):
        # Arrange: this job deployed the first commit, deploy.sh was run by hand on a second, and the checkout went back
        self.morning()
        self.age_files()
        self.git("checkout", "-q", "-b", "newer")
        by_hand = self.commit("second")
        self.deploy_by_hand()
        self.git("checkout", "-q", "work")
        self.crawl_finds("130933")
        # Act
        refused = self.morning()
        allowed = self.morning(MONEY_DEPLOY_ANY_COMMIT="1")
        self.age_files()
        self.crawl_finds("130934")
        next_day = self.morning()
        # Assert: the override deploys, and what it deployed is then the live commit
        self.assertEqual((refused[0], refused[2]), (1, []), refused[1])
        self.assertIn(f"does not contain {by_hand[:9]}", refused[1])
        self.assertEqual((allowed[0], allowed[2][-1:]), (0, ["deploy"]), allowed[1])
        self.assertEqual((next_day[0], next_day[2][-1:]), (0, ["deploy"]), next_day[1])

    def test_a_checkout_with_the_commit_deployed_by_hand_is_accepted(self):
        # Arrange
        self.morning()
        self.age_files()
        self.commit("second")
        self.deploy_by_hand()
        self.commit("third")
        self.crawl_finds("130933")
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls[-1:]), (0, ["deploy"]), log)

    def test_a_deploy_by_hand_from_another_worktree_counts(self):
        # Arrange
        self.morning()
        self.age_files()
        other = self.root / "other tree"
        self.git("worktree", "add", "-q", "-b", "newer", str(other))
        by_hand = self.commit("second", cwd=other)
        self.deploy_by_hand(other)
        self.crawl_finds("130933")
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls), (1, []), log)
        self.assertIn(f"does not contain {by_hand[:9]}", log)

    def test_a_run_killed_between_the_upload_and_the_marker_counts(self):
        # Arrange
        self.morning()
        self.age_files()
        self.git("checkout", "-q", "-b", "newer")
        killed = self.commit("second")
        self.crawl_finds("130933")
        stub = self.root / "killed_deploy.sh"
        stub.write_text(f"#!/bin/bash\n'{self.repo}/deploy/money/deploy.sh'\nsleep 1.1\nkill -9 $PPID\n")
        stub.chmod(0o755)
        self.assertEqual(self.morning(MONEY_DEPLOY_CMD=str(stub))[0], -9)
        self.git("checkout", "-q", "work")
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls), (1, []), log)
        self.assertIn(f"does not contain {killed[:9]}", log)

    def test_the_real_deploy_script_leaves_the_archive_these_checks_read(self):
        # Arrange
        script = (DEPLOY / "deploy.sh").read_text(encoding="utf-8")
        # Assert: written beside the script, before the upload, and not deleted after it
        self.assertIn('HERE="$(cd "$(dirname "$0")" && pwd)"', script)
        self.assertLess(script.index('-o "$HERE/site.tar.zst"'), script.index("railway up --detach"))
        self.assertNotIn("site.tar.zst", script[script.index("railway up --detach"):])

    def test_a_checkout_without_the_deployed_commit_is_refused(self):
        # Arrange: deployed from a second commit, then the checkout is switched to a branch without it
        self.git("branch", "older")
        deployed = self.commit("second")
        self.morning()
        self.age_files()
        self.git("checkout", "-q", "older")
        self.crawl_finds("130933")
        # Act
        refused = self.morning()
        allowed = self.morning(MONEY_DEPLOY_ANY_COMMIT="1")
        # Assert
        self.assertEqual((refused[0], refused[2]), (1, []), refused[1])
        self.assertIn(f"does not contain {deployed[:9]}", refused[1])
        self.assertEqual((allowed[0], allowed[2][-1:]), (0, ["deploy"]), allowed[1])
        self.assertIn(self.git("rev-parse", "older"), self.mark.read_text())

    def test_a_merge_of_the_deployed_branch_is_accepted(self):
        # Arrange
        self.git("branch", "main")
        self.commit("second")
        self.morning()
        self.age_files()
        self.git("checkout", "-q", "main")
        self.commit("elsewhere")
        self.git("merge", "-q", "--no-ff", "-m", "merge", "work")
        self.crawl_finds("130933")
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls[-1:]), (0, ["deploy"]), log)

    def test_a_checkout_switched_while_the_tests_run_is_refused(self):
        # Arrange
        self.git("branch", "older")
        self.commit("second")
        self.morning()
        self.age_files()
        self.crawl_finds("130933")
        (self.root / "during_tests.sh").write_text(f"git -C '{self.repo}' checkout -q older\n")
        # Act
        code, log, calls = self.morning()
        # Assert
        self.assertEqual((code, calls), (1, ["pta", "reverify", "tests"]), log)

    def test_the_cache_folder_and_the_deploy_command_can_be_overridden(self):
        # Arrange
        cache = self.root / "other cache"
        cache.mkdir()
        self.fill(cache)
        before = {p.name: p.read_bytes() for p in self.cache.iterdir()}
        other = self.root / "other_deploy.sh"
        other.write_text(f"#!/bin/bash\necho other >>'{self.root}/calls.log'\n")
        other.chmod(0o755)
        # Act
        code, log, calls = self.morning(MONEY_CACHE=str(cache), MONEY_DEPLOY_CMD=str(other))
        # Assert
        self.assertEqual((code, calls), (0, ["pta", "reverify", "tests", "other"]), log)
        self.assertTrue((cache / "last_deploy").exists())
        self.assertEqual({p.name: p.read_bytes() for p in self.cache.iterdir()}, before)


class DeployCheckoutTest(unittest.TestCase):
    """deploy.sh in a clone of a local origin; python3 (the build, the checks, IndexNow), tar, zstd and railway are stubs
    that log their arguments to calls.log; python3 fails for the step named in the file `failing`."""

    KEY = "0" * 32

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        stubs = self.root / "bin"
        stubs.mkdir()
        for name in ("python3", "tar", "zstd", "railway"):
            (stubs / name).write_text(f'#!/bin/bash\necho "{name} $*" >>"{self.root}/calls.log"\n'
                                      + {"zstd": 'for last; do :; done; echo site >"$last"\n',
                                         "python3": f'[ "$(basename "$1") $2" != "$(cat "{self.root}/failing" 2>/dev/null)" ]\n'}.get(name, ""),
                                      encoding="utf-8")
            (stubs / name).chmod(0o755)
        env = {k: v for k, v in os.environ.items() if not k.startswith(("MONEY_", "GIT_", "INDEXNOW_", "DEPLOY_"))}
        self.env = {**env, "PATH": f"{stubs}{os.pathsep}{env['PATH']}", "GIT_CONFIG_GLOBAL": os.devnull}
        self.git(self.root, "init", "-q", "--bare", "-b", "main", "origin.git")
        self.repo = self.clone("checkout")
        for rel, text in {"site/index.html": "one", "pipeline/build.py": "one", "README.md": "one",
                          ".gitignore": "site_money/\npipeline/.cache/\ndeploy/money/site.tar.zst\n"}.items():
            (self.repo / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.repo / rel).write_text(text, encoding="utf-8")
        (self.repo / "deploy/money").mkdir(parents=True)
        shutil.copy(DEPLOY / "deploy.sh", self.repo / "deploy/money/deploy.sh")
        self.commit(self.repo)
        self.git(self.repo, "push", "-q", "origin", "HEAD:main")

    def git(self, folder, *args):
        subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org", *args], cwd=folder, env=self.env,
                       check=True, capture_output=True, text=True)

    def clone(self, name):
        self.git(self.root, "clone", "-q", "origin.git", name)
        return self.root / name

    def commit(self, folder):
        self.git(folder, "add", "-A")
        self.git(folder, "commit", "-q", "-m", "change")

    def main_moves_on(self):
        """Someone else's change lands on main; the checkout has not fetched it."""
        other = self.clone("other")
        (other / "site/index.html").write_text("two", encoding="utf-8")
        self.commit(other)
        self.git(other, "push", "-q", "origin", "HEAD:main")

    def deploy(self, **extra):
        """One run: (exit code, its output, the stub calls)."""
        calls = self.root / "calls.log"
        calls.unlink(missing_ok=True)
        done = subprocess.run(["/bin/bash", str(self.repo / "deploy/money/deploy.sh")], env={**self.env, **extra}, timeout=60,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        return done.returncode, done.stdout, calls.read_text().splitlines() if calls.exists() else []

    def assert_refused(self, message):
        code, log, calls = self.deploy()
        self.assertEqual((code, calls), (1, []), log)
        self.assertIn(message, log)

    def assert_deployed(self, **extra):
        code, log, calls = self.deploy(**extra)
        self.assertEqual(code, 0, log)
        self.assertEqual(sum(c.startswith("railway up") for c in calls), 1, calls)
        return calls

    def test_a_committed_branch_on_top_of_main_is_deployed_with_its_generated_files(self):
        # Arrange
        (self.repo / "site/index.html").write_text("newer", encoding="utf-8")
        self.commit(self.repo)
        (self.repo / "site_money").mkdir()
        (self.repo / "site_money/index.html").write_text("built", encoding="utf-8")
        # Act / Assert
        self.assert_deployed()

    def test_a_checkout_behind_main_is_refused_before_the_build(self):
        # Arrange
        self.main_moves_on()
        # Act / Assert
        self.assert_refused("missing 1 commit(s) from origin/main")

    def test_uncommitted_changes_to_what_ships_are_refused(self):
        for name in ("site/index.html", "pipeline/build.py", "deploy/money/new.conf"):
            with self.subTest(file=name):
                # Arrange
                path = self.repo / name
                before = path.read_text() if path.exists() else None
                path.write_text("changed", encoding="utf-8")
                # Act / Assert
                self.assert_refused(name)
                path.unlink() if before is None else path.write_text(before, encoding="utf-8")
        (self.repo / "README.md").write_text("changed", encoding="utf-8")
        self.assert_deployed()

    def test_an_unreachable_origin_is_refused(self):
        # Arrange
        self.git(self.repo, "remote", "set-url", "origin", str(self.root / "gone.git"))
        # Act / Assert
        self.assert_refused("could not fetch origin/main")

    def test_the_override_deploys_anyway(self):
        # Arrange
        self.main_moves_on()
        (self.repo / "site/index.html").write_text("changed", encoding="utf-8")
        # Act / Assert
        self.assert_deployed(DEPLOY_ANY_CHECKOUT="1")

    def built(self, pages):
        """What the build and fingerprint.py would have left, had they not been stubs."""
        (self.repo / "site_money/data").mkdir(parents=True, exist_ok=True)
        (self.repo / "site_money/data/pages.sha256").write_text(pages, encoding="utf-8")
        (self.repo / "pipeline/.cache/money").mkdir(parents=True, exist_ok=True)

    def announced(self):
        """Deploy with a key: did it submit to IndexNow?"""
        return any("indexnow.py submit https://money.schoolsinreach.com/sitemap.xml" in c for c in self.assert_deployed(INDEXNOW_KEY=self.KEY))

    def test_indexnow_hears_of_changed_pages_once_they_are_live_and_never_without_a_key(self):
        # Arrange
        self.built("first")
        # Act
        without, with_key = self.assert_deployed(), self.assert_deployed(INDEXNOW_KEY=self.KEY)
        # Assert
        steps = [" ".join(Path(w).name for w in c.split()[:3]) for c in with_key]
        order = [steps.index(s) for s in ("python3 fingerprint.py write", "tar cf -", "railway up --detach",
                                          "python3 fingerprint.py wait", "python3 indexnow.py submit")]
        self.assertEqual(order, sorted(order))
        self.assertFalse([c for c in without if "indexnow.py" in c or "fingerprint.py wait" in c])

    def test_indexnow_is_not_told_again_until_a_page_changes(self):
        # Arrange
        self.built("first")
        first, same = self.announced(), self.announced()
        # Act
        self.built("second")
        # Assert
        self.assertEqual((first, same, self.announced()), (True, False, True))

    def test_a_submission_that_failed_is_tried_again_at_the_next_deploy(self):
        for step in ("fingerprint.py wait", "indexnow.py submit"):
            with self.subTest(failing=step):
                # Arrange
                self.built(f"before {step}")
                (self.root / "failing").write_text(step, encoding="utf-8")
                self.announced()   # the deploy itself succeeds
                (self.root / "failing").unlink()
                # Act / Assert
                self.assertTrue(self.announced())


class FingerprintTest(unittest.TestCase):
    PAGE = '<link href="/assets/site.css?v={}"><p>{}</p>'

    def site(self, words="first", version="0" * 10, name="about"):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        site = Path(tmp.name)
        (site / "data").mkdir()
        (site / name).mkdir()
        (site / name / "index.html").write_text(self.PAGE.format(version, words), encoding="utf-8")
        return site

    def test_only_a_page_s_words_or_address_change_it(self):
        # Arrange
        first = fingerprint.fingerprint(self.site())
        # Act / Assert
        self.assertEqual(fingerprint.fingerprint(self.site(version="a" * 10)), first)
        self.assertNotEqual(fingerprint.fingerprint(self.site(words="second")), first)
        self.assertNotEqual(fingerprint.fingerprint(self.site(name="contact")), first)

    def test_write_leaves_it_where_the_live_site_serves_it(self):
        # Arrange
        site = self.site()
        # Act
        code = fingerprint.main(["write", str(site)])
        # Assert
        self.assertEqual(code, 0)
        self.assertEqual((site / urlsplit(fingerprint.LIVE).path.lstrip("/")).read_text().strip(), fingerprint.fingerprint(site))

    def test_waiting_ends_when_the_new_build_is_live_or_the_time_is_up(self):
        # Arrange: the first deploy ever (nothing there), the previous build, then the new one
        for seconds, expected in ((60, True), (30, False), (0, False)):
            with self.subTest(seconds=seconds):
                answers, now = iter([OSError("404"), "old\n", "new\n"]), [0]

                def fetch(url):
                    answer = next(answers)
                    if isinstance(answer, Exception):
                        raise answer
                    return answer

                def sleep(interval):
                    now[0] += interval
                # Act
                live = fingerprint.wait_until_live("new", seconds, fetch=fetch, sleep=sleep, clock=lambda: now[0])
                # Assert
                self.assertEqual(live, expected)


class NginxHeadersTest(unittest.TestCase):
    """add_header is not inherited by a location with its own add_header, so each one must include the headers."""

    def setUp(self):
        self.template = (DEPLOY / "nginx.conf.template").read_text(encoding="utf-8")
        self.headers = headers_conf()

    def test_every_location_that_adds_a_header_includes_the_security_headers(self):
        # Arrange
        lines = [ln.strip() for ln in self.template.splitlines() if ln.strip().startswith("location")]
        # Assert
        self.assertGreaterEqual(len(lines), 8)
        for line in lines:
            if "add_header" in line:
                self.assertIn("include /etc/nginx/snippets/security-headers.conf;", line, line)
        server = self.template.split("server {", 1)[1].split("\n  location", 1)[0]
        self.assertIn("include /etc/nginx/snippets/security-headers.conf;", server)
        self.assertEqual(self.template.count("{"), self.template.count("}"))

    def test_the_fixed_headers(self):
        self.assertEqual(self.headers["Strict-Transport-Security"], "max-age=31536000")
        self.assertEqual(self.headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(self.headers["Referrer-Policy"], "strict-origin-when-cross-origin")
        self.assertEqual(self.headers["X-Frame-Options"], "$money_frame_options")

    def test_only_the_embed_badge_can_be_framed(self):
        # Arrange
        maps = dict(re.findall(r"map \$uri \$(\w+) \{(.*?)\}", self.template, re.S))
        # Assert
        self.assertIn('default "\'none\'";', maps["money_frame_ancestors"])
        self.assertIn('~^/embed/ "*";', maps["money_frame_ancestors"])
        self.assertIn('default "DENY";', maps["money_frame_options"])
        self.assertIn('~^/embed/ "";', maps["money_frame_options"])  # an empty value: nginx leaves the header out
        self.assertEqual(parse_csp(self.headers["Content-Security-Policy"])["frame-ancestors"], ["$money_frame_ancestors"])

    def test_a_list_page_that_no_longer_exists_redirects_to_the_first_page(self):
        # Arrange
        blocks = re.findall(r"location ~ (\^/\(council\|constituency\|trust\)/[^ ]+) \{(.*?)\n  \}", self.template, re.S)
        rules = {pattern: body for pattern, body in blocks}
        # Act
        index_rule = rules.get("^/(council|constituency|trust)/(\\d+)/?$", "")
        area_rule = rules.get("^/(council|constituency|trust)/([^/\\r\\n]+)/(\\d+)/?$", "")
        # Assert: a missing numbered page goes to its list's first page, an existing one is served, headers still sent
        self.assertIn("if (!-e $request_filename) { return 301 /$1/$is_args$args; }", index_rule)
        self.assertIn("if (!-e $request_filename) { return 301 /$1/$2/$is_args$args; }", area_rule)
        for body in (index_rule, area_rule):
            self.assertIn("try_files $uri $uri/ =404;", body)
            self.assertIn("include /etc/nginx/snippets/security-headers.conf;", body)

    def test_dotfiles_are_refused(self):
        self.assertIn("location ~ /\\. { deny all; }", self.template)
        self.assertLess(self.template.index("location ~ /\\."), self.template.index("location ~* \\.geojson$"))


class ContentSecurityPolicyTest(unittest.TestCase):
    """The CSP allows exactly what a fixture build loads, and nothing that would make it pointless."""

    @classmethod
    def setUpClass(cls):
        from pipeline.money import build_money, site
        from pipeline.money.test_build_money import full_rows, make_site as fixture_site, school, write_dsg
        cls.site = site
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        schools = [school(100000 + i, f"Peer {i}", constituency="Hackney North and Stoke Newington", postcode="N16 0NX",
                          lat=51.56 + i / 1000, lon=-0.075) for i in range(6)]
        rows = [r for i in range(6) for r in full_rows(str(100000 + i), reserve=40_000 + 5_000 * i)]
        site_dir, history, links, pta = fixture_site(root, [("204", "Hackney")], {"204": schools}, rows)
        cls.out = root / "site_money"
        build_money.build(site_dir, history, links, pta, out=cls.out, dsg_path=write_dsg(root / "dsg.json"))
        cls.csp = parse_csp(headers_conf()["Content-Security-Policy"])
        cls.pages = {p: p.read_text(encoding="utf-8") for p in cls.out.rglob("*.html")}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_no_unsafe_script_sources(self):
        # Assert
        for directive, sources in self.csp.items():
            self.assertNotIn("'unsafe-eval'", sources, directive)
            if directive != "style-src":
                self.assertNotIn("'unsafe-inline'", sources, directive)
        self.assertEqual(self.csp["default-src"], ["'self'"])
        self.assertEqual(self.csp["object-src"], ["'none'"])
        self.assertEqual(self.csp["base-uri"], ["'self'"])
        self.assertNotIn("*", self.csp["script-src"])

    def test_every_inline_script_is_hashed_and_no_handler_attribute_needs_one(self):
        # Arrange
        hashes = set()
        handlers = set()
        for html in self.pages.values():
            for attrs, body in re.findall(r"<script(?![^>]*\bsrc=)([^>]*)>(.*?)</script>", html, re.S):
                kind = re.search(r'type="([^"]+)"', attrs)
                if kind and kind.group(1) in ("application/json", "application/ld+json"):
                    continue  # data blocks are never run
                hashes.add("'sha256-" + base64.b64encode(hashlib.sha256(body.encode("utf-8")).digest()).decode() + "'")
            handlers.update(re.findall(r'\son[a-z]+="[^"]*"', html))
        boot = self.site.AUDIENCE_BOOT.removeprefix("<script>").removesuffix("</script>")
        # Assert
        self.assertTrue(hashes)
        self.assertLessEqual(hashes, set(self.csp["script-src"]))
        self.assertIn("'sha256-" + base64.b64encode(hashlib.sha256(boot.encode()).digest()).decode() + "'", self.csp["script-src"])
        self.assertLessEqual(handlers, {' onsubmit="return false"'}, "app.js makes the compare finder's handler redundant")
        self.assertIn('form.addEventListener("submit", function (e) { e.preventDefault();', (ASSETS / "app.js").read_text(encoding="utf-8"))

    def test_every_external_resource_in_the_built_pages_is_allowed(self):
        # Arrange
        checks = []
        for html in self.pages.values():
            checks += [("script-src", u) for u in re.findall(r'<script[^>]*\bsrc="(https://[^"]+)"', html)]
            for tag in re.findall(r"<link[^>]*>", html):
                href = re.search(r'href="(https://[^"]+)"', tag)
                if href and 'rel="stylesheet"' in tag:
                    checks.append(("style-src", href.group(1)))
                    # Leaflet's stylesheet draws images from beside it (images/layers.png ...)
                    checks.append(("img-src", urljoin(href.group(1), "images/layers.png")))
            checks += [("img-src", u) for u in re.findall(r'<img[^>]*\bsrc="(https://[^"]+)"', html)]
            checks += [("connect-src", u) for u in re.findall(r'data-tiles="(https://[^"]+)"', html)]
        # Assert
        names = {urlsplit(u).path.rsplit("/", 1)[-1] for _, u in checks}
        self.assertLessEqual({"leaflet.min.js", "protomaps-leaflet.js", "leaflet.min.css", "uk.pmtiles"}, names)
        for directive, url in checks:
            with self.subTest(directive=directive, url=url):
                self.assertTrue(allows(self.csp[directive], url))

    def test_the_optional_analytics_loader_and_posthog_are_allowed(self):
        # Arrange
        loader = "https://hammantlabs.com/a.js"
        posthog_script = "https://eu-assets.i.posthog.com/static/array.js"
        posthog_events = "https://eu.i.posthog.com/e/"
        # Act / Assert
        self.assertTrue(allows(self.csp["script-src"], loader))
        self.assertTrue(allows(self.csp["script-src"], posthog_script))
        self.assertTrue(allows(self.csp["connect-src"], posthog_events))
        self.assertTrue(allows(self.csp["connect-src"], loader))

    def test_every_library_and_service_the_scripts_load_is_allowed(self):
        # Arrange: script URL constants (loaded on demand as <script>) and fetches to other hosts
        checks = []
        for name in ("app.js", "deck.js", "wrapped.js", "map.js", "tools.js", "trend.js"):
            js = (self.out / "assets" / name).read_text(encoding="utf-8")
            checks += [("script-src", u) for u in re.findall(r'_URL = "(https://[^"]+\.js)"', js)]
            checks += [("connect-src", u + "N16%200NX") for u in re.findall(r'fetch\("(https://[^"]+)"', js)]
        # Assert
        names = {urlsplit(u).path.rsplit("/", 1)[-1] for _, u in checks}
        self.assertLessEqual({"pptxgen.bundle.js", "mp4-muxer.js", "qrcode.min.js", "N16%200NX"}, names)
        self.assertIn(("connect-src", "https://api.postcodes.io/postcodes/N16%200NX"), checks)
        for directive, url in checks:
            with self.subTest(directive=directive, url=url):
                self.assertTrue(allows(self.csp[directive], url))

    def test_the_policy_is_pinned_to_the_versions_in_use(self):
        # A library on another version, or another package on the same CDN, is refused.
        self.assertFalse(allows(self.csp["script-src"], "https://cdn.jsdelivr.net/npm/pptxgenjs@3.11.0/dist/pptxgen.bundle.js"))
        self.assertFalse(allows(self.csp["script-src"], "https://cdn.jsdelivr.net/npm/evil@1.0.0/x.js"))
        self.assertFalse(allows(self.csp["connect-src"], "https://example.org/collect"))
        self.assertTrue(allows(self.csp["img-src"], "data:image/gif;base64,R0lGODlh"))
        self.assertTrue(allows(self.csp["media-src"], "blob:https://money.schoolsinreach.com/1"))


if __name__ == "__main__":
    sys.exit(unittest.main())
