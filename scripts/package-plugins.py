"""Build the directory archives (only on an explicit release request): Claude, ChatGPT submission, ChatGPT browser test.

As in Pipeline: python3 scripts/package-plugins.py [--host claude|chatgpt] [--review OPTION] [--browser-app-id ID] [--output DIR]
Without --host both hosts are built. The ChatGPT submission's review cases are in plugins/chatgpt/review/plugin-features.json (five plugin actions and three
requests the plugin declines); plugin.json carries the same cases. --browser-app-id builds a private ChatGPT web test ZIP bound to the ChatGPT app
registered for https://mcp.trialagents.com/ctis/chatgpt (.app.json instead of the portable mcp.json).
"""
from pathlib import Path
import argparse
import json
import re
import struct
import zipfile

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--output", type=Path, default=ROOT / "dist")
parser.add_argument("--host", choices=("claude", "chatgpt"), help="Build only this host's archive")
parser.add_argument("--browser-app-id", help="Build a private ChatGPT web test ZIP for this registered app ID")
parser.add_argument("--review", choices=("plugin-features",), help="The ChatGPT review-case option to submit")
parser.add_argument("--demo-recording-url", help="The reviewer walkthrough (review.demo_recording_url); without it the dashboard's saved value is kept")
args = parser.parse_args()
if args.browser_app_id is not None:
    if args.host == "claude" or not re.fullmatch(r"(?:asdk_app_|connector_|templated_apps_)[A-Za-z0-9][A-Za-z0-9_-]*", args.browser_app_id):
        parser.error("--browser-app-id requires the registered ChatGPT app ID for the /ctis/chatgpt endpoint")
    args.host = "chatgpt"
args.output.mkdir(parents=True, exist_ok=True)


def files(base):
    return {p.relative_to(base).as_posix(): p.read_bytes() for p in base.rglob("*") if p.is_file() and not p.is_symlink()}


def write_zip(destination, payload):
    with zipfile.ZipFile(destination, "w") as archive:
        for name, content in sorted(payload.items()):
            item = zipfile.ZipInfo(name, (2026, 11, 26, 0, 0, 0))
            item.external_attr = 0o100644 << 16
            archive.writestr(item, content, compress_type=zipfile.ZIP_DEFLATED)
    with zipfile.ZipFile(destination) as archive:
        assert archive.testzip() is None
    print(destination)


def square_png(data, minimum):
    assert data[:16] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", "expected a PNG"
    width, height = struct.unpack(">II", data[16:24])
    assert width == height and minimum <= width <= 4096 and len(data) <= 5 * 1024 * 1024, (width, height, len(data))


claude = json.loads((ROOT / "plugins/claude/.claude-plugin/plugin.json").read_text())
for host in ((args.host,) if args.host else ("claude", "chatgpt")):
    payload = files(ROOT / "plugins" / host)
    # Review-case options are inputs to the build, not part of the plugin.
    options = {name.removeprefix("review/").removesuffix(".json"): json.loads(payload.pop(name)) for name in sorted(payload) if name.startswith("review/")}
    target = host
    if host == "claude":
        manifest = claude
        server = json.loads(payload[".mcp.json"])["mcpServers"]["trialagents-ctis"]
        assert server == {"type": "http", "url": "https://mcp.trialagents.com/ctis/claude"}, server
        assert payload[manifest["icon"]] == (ROOT / "assets" / "claude-mark.png").read_bytes()
        assert payload[manifest["icon"]].startswith(b"\x89PNG\r\n\x1a\n")
        listing = json.loads((ROOT / ".claude-plugin" / "marketplace.json").read_bytes())
        assert listing["plugins"][0]["version"] == manifest["version"], "marketplace.json and plugin.json versions differ"
    else:
        manifest = json.loads(payload["plugin.json"])
        ext = manifest["extensions"]["com.openai"]
        ui = ext["interface"]
        # The same plugin as for Claude: name, version, publisher, links and keywords.
        for key in ("name", "author", "homepage", "repository", "license", "keywords"):
            assert manifest[key] == claude[key], key
        assert ui["displayName"] == claude["displayName"]
        assert (ui["supportURL"], ui["privacyPolicyURL"], ui["termsOfServiceURL"]) == (claude["supportUrl"], claude["privacyPolicyUrl"], claude["termsOfServiceUrl"])
        for key, maximum in (("displayName", 30), ("shortDescription", 30), ("longDescription", 4000), ("developerName", 80)):
            assert 0 < len(ui[key]) <= maximum, key
        prompts = ui["defaultPrompt"]
        assert 1 <= len(prompts) <= 3 and len(set(prompts)) == len(prompts) and all(len(p) <= 128 for p in prompts)
        assert ext["onboardingSkill"] == "./skills/ctis/SKILL.md"
        assert set(options) == {"plugin-features"}, sorted(options)
        assert ext["review"]["test_cases"] == options["plugin-features"]["test_cases"], "plugin.json carries the plugin-features cases"
        for option in options.values():
            cases = option["test_cases"]
            assert len(cases["positive"]) == 5 and len(cases["negative"]) == 3
            assert all({"description", "prompt", "tools_triggered", "expected_behavior"} <= c.keys() for c in cases["positive"])
            assert all({"description", "prompt"} <= c.keys() for c in cases["negative"])
        server = json.loads(payload["mcp.json"])["mcpServers"]["trialagents-ctis"]
        assert server["url"] == "https://mcp.trialagents.com/ctis/chatgpt" and server["extensions"]["com.openai"]["auth"]["type"] == "oauth", server
        # OpenAI rejects a dcr auth block without its three endpoint URLs (mcp_auth_incomplete), even with discovery metadata.
        auth = server["extensions"]["com.openai"]["auth"]
        assert auth["client"]["mode"] == "dcr" and all(str(auth.get(k, "")).startswith("https://intel.trialagents.com/oauth/") for k in ("authorizationUrl", "tokenUrl", "registrationUrl")), auth
        if args.demo_recording_url:
            assert re.fullmatch(r"https://\S+", args.demo_recording_url), "--demo-recording-url must be an https URL"
            ext["review"]["demo_recording_url"] = args.demo_recording_url
        assert ".app.json" not in payload and "apps" not in ext
        for key, source in (("logo", "chatgpt-mark-light.png"), ("composerIcon", "chatgpt-mark-light.png"),
                            ("logoDark", "chatgpt-mark-dark.png"), ("composerIconDark", "chatgpt-mark-dark.png")):
            payload[ui[key].removeprefix("./")] = (ROOT / "assets" / source).read_bytes()
            square_png(payload[ui[key].removeprefix("./")], 256 if key.startswith("logo") else 48)
        target = "chatgpt-submission"
        if args.browser_app_id is not None:
            target = "chatgpt-browser"
            del payload["mcp.json"]
            ext["apps"] = "./.app.json"
            for key in ("test_cases", "prompts"):
                ext["review"].pop(key, None)
            payload[".app.json"] = (json.dumps({"apps": {"trialagents-ctis": {"id": args.browser_app_id, "required": True}}}, indent=2) + "\n").encode()
            payload["plugin.json"] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode()
    assert "skills/ctis/SKILL.md" in payload
    if target != "chatgpt-submission":
        write_zip(args.output / f"trialagents-ctis-{target}-{manifest['version']}.zip", payload)
        continue
    for option in ((args.review,) if args.review else ("plugin-features",)):
        ext["review"]["test_cases"] = options[option]["test_cases"]
        ext["review"]["prompts"] = [c["prompt"] for c in options[option]["test_cases"]["positive"]]
        payload["plugin.json"] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode()
        write_zip(args.output / f"trialagents-ctis-{target}-{option}-{manifest['version']}.zip", payload)
