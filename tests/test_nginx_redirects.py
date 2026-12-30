"""The redirects in the two nginx templates, each asked of a real nginx on 127.0.0.1 that serves an empty folder.

A redirect answers with nothing but its own Location, whatever bytes the asked-for path decodes to, and ordinary old
links still land where they did. Skipped where nginx is not installed; the check on the rules' text always runs.
"""

import re
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
TEMPLATES = {"money": DEPLOY / "money/nginx.conf.template", "www": DEPLOY / "railway/nginx.conf.template"}
NGINX = shutil.which("nginx")
BREAKS = ("%0d%0a", "%0a", "%0d", "%0D%0A%0D%0A")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class RedirectRulesTest(unittest.TestCase):
    def test_scripts_and_styles_are_revalidated_on_both_sites(self):
        for name, template in TEMPLATES.items():
            with self.subTest(service=name):
                # Arrange
                extensions = ("js", "css")
                # Act
                config = template.read_text(encoding="utf-8")
                # Assert
                for extension in extensions:
                    self.assertIn(rf'location ~* \.{extension}$ {{ add_header Cache-Control "no-cache";', config)

    def test_no_captured_path_that_reaches_a_redirect_can_hold_a_line_break(self):
        for name, template in TEMPLATES.items():
            # Arrange
            rules = re.findall(r"location ~\*? (\S+) \{(.*?)\n  (?=location|#|\n|\})", template.read_text(encoding="utf-8") + "\n", re.S)
            redirects = [pattern for pattern, body in rules if re.search(r"return 30\d [^;]*\$\d", body)]
            self.assertTrue(redirects, name)
            for pattern in redirects:
                for group in re.findall(r"\((?!\?)([^()]*)\)", pattern):
                    with self.subTest(template=name, pattern=pattern, group=group):
                        # Act and assert
                        for text in ("a\rb", "a\nb", "a\r\nb", "\r", "\n"):
                            self.assertIsNone(re.fullmatch(group, text))


@unittest.skipUnless(NGINX, "nginx is not installed")
class LocalNginxTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.ports = {}
        for name, template in TEMPLATES.items():
            home = Path(cls.tmp.name) / name
            (home / "html").mkdir(parents=True)
            (home / "logs").mkdir()
            port = cls.ports[name] = free_port()
            conf = (template.read_text(encoding="utf-8")
                    .replace("listen ${PORT};", f"listen 127.0.0.1:{port};")
                    .replace("/usr/share/nginx/html", str(home / "html"))
                    .replace("/etc/nginx/snippets/", f"{DEPLOY / 'money'}/"))
            (home / "nginx.conf").write_text(
                f"daemon off; master_process off; pid {home}/nginx.pid; error_log {home}/logs/error.log;\n"
                f"events {{}}\nhttp {{ access_log off;\n{conf}\n}}\n", encoding="utf-8")
            process = subprocess.Popen([NGINX, "-p", str(home), "-e", str(home / "logs/error.log"), "-c", str(home / "nginx.conf")],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            cls.addClassCleanup(process.wait, 10)
            cls.addClassCleanup(process.terminate)
            for _ in range(100):
                try:
                    socket.create_connection(("127.0.0.1", port), 1).close()
                    break
                except OSError:
                    time.sleep(0.05)
            else:
                raise RuntimeError((home / "logs/error.log").read_text(encoding="utf-8"))

    def ask(self, name, path):
        """(status, header lines, body) exactly as the bytes came back."""
        with socket.create_connection(("127.0.0.1", self.ports[name]), 5) as s:
            s.sendall(f"GET {path} HTTP/1.1\r\nHost: test.example\r\nConnection: close\r\n\r\n".encode("ascii"))
            raw = b"".join(iter(lambda: s.recv(65536), b""))
        head, _, body = raw.decode("latin-1").partition("\r\n\r\n")
        lines = head.split("\r\n")
        return int(lines[0].split()[1]), lines[1:], body

    def test_a_line_break_in_the_path_never_reaches_the_answer(self):
        paths = {"money": ("/school/aa{}X-Marker:%20zz/wrapped", "/council/aa{}X-Marker:%20zz/9/",
                           "/constituency/aa{}X-Marker:%20zz/9", "/trust/aa{}X-Marker:%20zz/9/"),
                 "www": ("/money/aa{}X-Marker:%20zz", "/money/{}X-Marker:%20zz")}
        for name, shapes in paths.items():
            for shape in shapes:
                for line_break in BREAKS:
                    with self.subTest(service=name, path=shape.format(line_break)):
                        # Act
                        status, headers, body = self.ask(name, shape.format(line_break))
                        # Assert
                        self.assertEqual(status, 404)
                        self.assertNotIn("X-Marker", "\n".join(headers) + body)
                        self.assertNotRegex("".join(headers), r"[\r\n]")

    def test_old_links_still_land_where_they_did(self):
        expected = {
            ("money", "/wrapped"): "/video/",
            ("money", "/school/100001-st-mary-s-school/wrapped"): "/school/100001-st-mary-s-school/video/",
            ("money", "/school/100001-st-mary-s-school/wrapped/?from=a&b=1"): "/school/100001-st-mary-s-school/video/?from=a&b=1",
            ("money", "/council/hackney/99/"): "/council/hackney/",
            ("money", "/constituency/hackney-south-and-shoreditch/99"): "/constituency/hackney-south-and-shoreditch/",
            ("money", "/trust/44/?q=1"): "/trust/?q=1",
            ("www", "/money"): "https://money.schoolsinreach.com/",
            ("www", "/money/"): "https://money.schoolsinreach.com/",
            ("www", "/money/school/100001-x/?a=1"): "https://money.schoolsinreach.com/school/100001-x/?a=1",
            ("www", "/money/school/100001-x/%0A"): "https://money.schoolsinreach.com/school/100001-x/",
        }
        for (name, path), location in expected.items():
            with self.subTest(service=name, path=path):
                # Act
                status, headers, _ = self.ask(name, path)
                # Assert
                self.assertEqual(status, 301)
                self.assertIn(f"Location: {location}", headers)


if __name__ == "__main__":
    unittest.main()
