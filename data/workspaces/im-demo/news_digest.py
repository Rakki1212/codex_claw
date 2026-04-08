#!/usr/bin/env python3
from __future__ import annotations

import argparse
import datetime as dt
import email.utils
import json
import re
import subprocess
import sys
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from zoneinfo import ZoneInfo


USER_AGENT = "Mozilla/5.0 (compatible; ai-news-digest/1.0)"
DEFAULT_CONFIG = "config.json"
MAX_ITEMS = 8

QUERY_SPECS = [
    ("OpenAI OR Anthropic OR DeepMind OR Meta AI OR NVIDIA AI when:1d", 1.25),
    ('"generative AI" OR "large language model" OR "AI model" when:1d', 1.0),
    ('"AI regulation" OR "AI funding" OR "AI chip" when:1d', 0.95),
]

POSITIVE_KEYWORDS = {
    "openai",
    "anthropic",
    "deepmind",
    "gemini",
    "google ai",
    "meta ai",
    "llm",
    "large language model",
    "generative ai",
    "ai model",
    "reasoning model",
    "nvidia",
    "microsoft ai",
    "ai chip",
    "ai startup",
    "ai regulation",
    "artificial intelligence",
}

NEGATIVE_PATTERNS = [
    r"\bopinion\b",
    r"\bletter to the editor\b",
    r"\bteenager\b",
    r"\bstudent\b",
    r"\bhigh school\b",
    r"\bpoem\b",
    r"\bsexual images\b",
    r"\bmovie\b",
    r"\bsports\b",
    r"\bhoroscope\b",
]


@dataclass
class NewsItem:
    title: str
    link: str
    source: str
    published_at: dt.datetime
    score: float


def load_config(config_path: Path) -> dict:
    with config_path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def load_state(state_path: Path) -> dict:
    if not state_path.exists():
        return {}
    with state_path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def save_state(state_path: Path, data: dict) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    with state_path.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)


def fetch_rss(query: str) -> bytes:
    params = urllib.parse.urlencode(
        {"q": query, "hl": "en-US", "gl": "US", "ceid": "US:en"},
        quote_via=urllib.parse.quote,
    )
    url = f"https://news.google.com/rss/search?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read()


def parse_pubdate(value: str) -> dt.datetime:
    parsed = email.utils.parsedate_to_datetime(value)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(dt.timezone.utc)


def normalize_title(title: str) -> str:
    return re.sub(r"\s+", " ", title).strip()


def is_relevant(title: str, source: str) -> bool:
    haystack = f"{title} {source}".lower()
    if not any(keyword in haystack for keyword in POSITIVE_KEYWORDS):
        return False
    return not any(re.search(pattern, haystack) for pattern in NEGATIVE_PATTERNS)


def item_key(title: str) -> str:
    key = title.lower()
    key = re.sub(r"\s+-\s+[^-]+$", "", key)
    key = re.sub(r"[^a-z0-9]+", " ", key)
    return re.sub(r"\s+", " ", key).strip()


def collect_news(now: dt.datetime) -> list[NewsItem]:
    seen: dict[str, NewsItem] = {}
    earliest = now - dt.timedelta(days=1, hours=2)

    for query, query_weight in QUERY_SPECS:
        xml_bytes = fetch_rss(query)
        root = ET.fromstring(xml_bytes)
        channel = root.find("channel")
        if channel is None:
            continue

        for rank, item in enumerate(channel.findall("item"), start=1):
            title = normalize_title(item.findtext("title", ""))
            link = item.findtext("link", "").strip()
            source = item.findtext("source", "").strip() or "未知来源"
            pub_date = item.findtext("pubDate", "")
            if not title or not link or not pub_date:
                continue

            published_at = parse_pubdate(pub_date)
            if published_at < earliest:
                continue
            if not is_relevant(title, source):
                continue

            score = query_weight * (40 - min(rank, 30))
            age_hours = max((now - published_at).total_seconds() / 3600, 0)
            score -= age_hours * 0.35

            news_item = NewsItem(
                title=title,
                link=link,
                source=source,
                published_at=published_at,
                score=score,
            )
            key = item_key(title)
            existing = seen.get(key)
            if existing is None or news_item.score > existing.score:
                seen[key] = news_item

    items = sorted(seen.values(), key=lambda item: (item.score, item.published_at), reverse=True)
    return items[:MAX_ITEMS]


def format_time(ts: dt.datetime, timezone_name: str) -> str:
    tz = ZoneInfo(timezone_name)
    return ts.astimezone(tz).strftime("%Y-%m-%d %H:%M")


def render_markdown(items: list[NewsItem], report_date: str, run_at: dt.datetime, timezone_name: str) -> str:
    lines = [f"## {report_date}", ""]
    lines.append(f"- 生成时间：{format_time(run_at, timezone_name)}")
    lines.append("- 抓取范围：最近 24 小时")
    lines.append("- 说明：按相关度和时效性综合排序")
    lines.append("")

    for index, item in enumerate(items, start=1):
        lines.append(f"{index}. [{item.title}]({item.link})")
        lines.append(f"   - 来源：{item.source}")
        lines.append(f"   - 时间：{format_time(item.published_at, timezone_name)}")
        lines.append("")

    lines.append("---")
    lines.append("")
    return "\n".join(lines)


def build_card(report_date: str, items: list[NewsItem], doc_url: str, timezone_name: str) -> dict:
    fields = []
    for item in items[:5]:
        line = (
            f"**[{escape_markdown(item.title)}]({item.link})**\n"
            f"{escape_markdown(item.source)} | {format_time(item.published_at, timezone_name)}"
        )
        fields.append({"is_short": False, "text": {"tag": "lark_md", "content": line}})

    return {
        "header": {
            "template": "blue",
            "title": {"tag": "plain_text", "content": f"AI 热点日报 | {report_date}"},
        },
        "elements": [
            {
                "tag": "markdown",
                "content": "最近 24 小时 AI 热点已整理完成，完整归档见下方文档。",
            },
            {"tag": "div", "fields": fields},
            {
                "tag": "action",
                "actions": [
                    {
                        "tag": "button",
                        "text": {"tag": "plain_text", "content": "打开归档文档"},
                        "type": "primary",
                        "url": doc_url,
                    }
                ],
            },
        ],
    }


def escape_markdown(text: str) -> str:
    return re.sub(r"([\\`*_{}\[\]()#+\-.!|])", r"\\\1", text)


def run_command(args: list[str], input_text: str | None = None) -> str:
    result = subprocess.run(
        args,
        input=input_text,
        text=True,
        capture_output=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"command failed: {' '.join(args)}\n{result.stderr.strip()}")
    return result.stdout.strip()


def append_to_doc(document_id: str, markdown_text: str) -> None:
    run_command(
        [
            "feishu-cli",
            "doc",
            "add",
            document_id,
            "--content",
            markdown_text,
            "--content-type",
            "markdown",
            "--source-type",
            "content",
            "--index",
            "0",
        ]
    )


def send_card(email_address: str, card_path: Path) -> None:
    run_command(
        [
            "feishu-cli",
            "msg",
            "send",
            "--receive-id-type",
            "email",
            "--receive-id",
            email_address,
            "--msg-type",
            "interactive",
            "--content-file",
            str(card_path),
        ]
    )


def ensure_doc_header(document_id: str) -> None:
    header_text = "# AI 热点日报\n> 自动归档最近 24 小时 AI 热点新闻，最新日期在最上方。\n"
    try:
        raw = run_command(["feishu-cli", "doc", "blocks", document_id, "--all", "--raw"])
    except RuntimeError:
        raw = ""
    if "AI 热点日报" in raw:
        return
    append_to_doc(document_id, header_text)


def build_doc_url(base_url: str, document_id: str) -> str:
    return base_url.rstrip("/") + "/" + document_id


def execute(config_path: Path, force: bool) -> int:
    config = load_config(config_path)
    timezone_name = config.get("timezone", "Asia/Shanghai")
    state_path = config_path.parent / config.get("state_file", "state/news_digest_state.json")
    tmp_dir = config_path.parent / config.get("tmp_dir", "tmp")
    tmp_dir.mkdir(parents=True, exist_ok=True)

    tz = ZoneInfo(timezone_name)
    now = dt.datetime.now(dt.timezone.utc)
    report_date = now.astimezone(tz).strftime("%Y-%m-%d")
    state = load_state(state_path)

    if not force and state.get("last_report_date") == report_date:
        print(f"skip: {report_date} already processed")
        return 0

    items = collect_news(now)
    if not items:
        raise RuntimeError("no relevant AI news found in the last 24 hours")

    document_id = config["feishu"]["document_id"]
    recipient_email = config["feishu"]["recipient_email"]
    doc_url = build_doc_url(config["feishu"]["doc_base_url"], document_id)

    ensure_doc_header(document_id)
    markdown_text = render_markdown(items, report_date, now, timezone_name)
    append_to_doc(document_id, markdown_text)

    card = build_card(report_date, items, doc_url, timezone_name)
    card_path = tmp_dir / "latest_card.json"
    with card_path.open("w", encoding="utf-8") as fh:
        json.dump(card, fh, ensure_ascii=False, indent=2)
    send_card(recipient_email, card_path)

    state.update(
        {
            "last_report_date": report_date,
            "last_run_at": now.isoformat(),
            "last_titles": [item.title for item in items],
        }
    )
    save_state(state_path, state)
    print(f"ok: sent {len(items)} items for {report_date}")
    return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Daily AI news digest to Feishu")
    parser.add_argument("--config", default=DEFAULT_CONFIG)
    parser.add_argument("--force", action="store_true", help="send even if already sent today")
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    try:
        return execute(Path(args.config).resolve(), force=args.force)
    except Exception as exc:  # noqa: BLE001
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
