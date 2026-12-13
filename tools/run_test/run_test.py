#!/usr/bin/env python3
"""
AEO data test for DataForSEO (Standard queue) and Bright Data (AI scrapers).

Runs every prompt in prompts.csv on ChatGPT, Gemini, Google AI Overview and
Google AI Mode, several times each, saves every raw answer, and builds CSV
reports with brand frequency, citations and run-to-run consistency.

Only Python 3.8+ standard library is needed. No pip installs.

Commands:
  python3 run_test.py post      # posts the tasks (this is the only step that costs money)
  python3 run_test.py fetch     # collects finished answers (free), waits until all are done
  python3 run_test.py report    # builds the CSV reports from saved answers (free, re-runnable)
  python3 run_test.py all       # post + fetch + report
  python3 run_test.py compare   # compares providers against the live browser checks (free)

Add --provider brightdata to any of post/fetch/report/all to run Bright Data instead
of DataForSEO. Bright Data results go to output_brightdata/, DataForSEO to output/.

Useful options:
  --sandbox            use DataForSEO's free sandbox (dummy data) to check the script works
  --limit 3            only use the first 3 prompts (cheap trial)
  --runs 3             runs per prompt per surface (default 3)
  --surfaces chatgpt,gemini,ai_overview,ai_mode
  --yes                skip the "type yes to spend money" confirmation

Credentials are read from environment variables: DATAFORSEO_LOGIN and
DATAFORSEO_PASSWORD for DataForSEO, BRIGHTDATA_API_KEY for Bright Data.
If they are not set, the script asks for them (secrets are not shown on
screen). Never paste them into this file.
"""
import argparse
import base64
import csv
import getpass
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from datetime import datetime, timezone
from itertools import combinations
from pathlib import Path

HERE = Path(__file__).resolve().parent
LIVE_API = "https://api.dataforseo.com"
SANDBOX_API = "https://sandbox.dataforseo.com"

LLM_LOCATION_CODE = 2356  # India (country level is what the LLM scrapers support for now)
LANGUAGE_CODE = "en"      # answers follow the prompt's language anyway (Hinglish/Hindi prompts get Hinglish/Hindi answers)

SURFACES = {
    "chatgpt": {
        "post": "/v3/ai_optimization/chat_gpt/llm_scraper/task_post",
        "get": "/v3/ai_optimization/chat_gpt/llm_scraper/task_get/advanced/{id}",
        "location": "llm",
        "extra": {"force_web_search": True},
        "price": 0.0012,
    },
    "gemini": {
        "post": "/v3/ai_optimization/gemini/llm_scraper/task_post",
        "get": "/v3/ai_optimization/gemini/llm_scraper/task_get/advanced/{id}",
        "location": "llm",
        "extra": {},
        "price": 0.0012,
    },
    "ai_overview": {
        "post": "/v3/serp/google/organic/task_post",
        "get": "/v3/serp/google/organic/task_get/advanced/{id}",
        "location": "google",
        "extra": {"load_async_ai_overview": True, "depth": 10},
        "price": 0.0012,  # $0.0006 x2 because async AI Overview loading is on
    },
    "ai_mode": {
        "post": "/v3/serp/google/ai_mode/task_post",
        "get": "/v3/serp/google/ai_mode/task_get/advanced/{id}",
        "location": "google",
        "extra": {},
        "price": 0.0012,
    },
}

PENDING_CODES = {40601, 40602}  # "Task Handed", "Task In Queue"
POST_BATCH = 100                # DataForSEO accepts up to 100 tasks per POST


# --------------------------------------------------------------------------- API

class Api:
    def __init__(self, sandbox: bool):
        self.base = SANDBOX_API if sandbox else LIVE_API
        login = os.environ.get("DATAFORSEO_LOGIN") or input("DataForSEO API login: ").strip()
        password = os.environ.get("DATAFORSEO_PASSWORD") or getpass.getpass("DataForSEO API password (hidden): ").strip()
        self.auth = base64.b64encode(f"{login}:{password}".encode()).decode()

    def call(self, method, path, body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={"Authorization": "Basic " + self.auth, "Content-Type": "application/json"},
        )
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=120) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                body_text = e.read().decode("utf-8", "replace")[:500]
                if e.code in (401, 403):
                    sys.exit(f"Login failed ({e.code}). Check your API login/password. {body_text}")
                if attempt == 2:
                    raise RuntimeError(f"HTTP {e.code} on {path}: {body_text}")
            except urllib.error.URLError as e:
                if "CERTIFICATE_VERIFY_FAILED" in str(e):
                    sys.exit("SSL certificate error. On a Mac, run 'Install Certificates.command' "
                             "from your Python folder in Applications, then try again.")
                if attempt == 2:
                    raise
            time.sleep(3 * (attempt + 1))

    def balance(self):
        try:
            r = self.call("GET", "/v3/appendix/user_data")
            return r["tasks"][0]["result"][0]["money"]["balance"]
        except Exception:
            return None


# --------------------------------------------------------------------------- files

def out_dir(sandbox: bool) -> Path:
    d = HERE / ("output_sandbox" if sandbox else "output")
    (d / "raw").mkdir(parents=True, exist_ok=True)
    return d


def read_csv(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def write_csv(path, rows, fields):
    with open(path, "w", newline="", encoding="utf-8-sig") as f:  # utf-8-sig so Excel shows Hindi correctly
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        for r in rows:
            w.writerow({k: r.get(k, "") for k in fields})


def load_tasks(d):
    p = d / "tasks.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else []


def save_tasks(d, tasks):
    (d / "tasks.json").write_text(json.dumps(tasks, indent=2, ensure_ascii=False), encoding="utf-8")


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


# --------------------------------------------------------------------------- post

def cmd_post(args, api, d):
    existing = load_tasks(d)
    if existing and not args.force:
        sys.exit(f"{d/'tasks.json'} already has {len(existing)} tasks. Run 'fetch' to collect them, "
                 "or add --force to post a new set (this costs money again).")

    prompts = read_csv(HERE / "prompts.csv")[: args.limit or None]
    surfaces = args.surfaces
    n = len(prompts) * len(surfaces) * args.runs
    est = sum(SURFACES[s]["price"] for s in surfaces) * len(prompts) * args.runs
    print(f"\n{len(prompts)} prompts x {len(surfaces)} surfaces x {args.runs} runs = {n} tasks")
    print(f"Estimated cost: ${est:.2f}" + ("  (sandbox: free)" if args.sandbox else ""))
    bal = api.balance()
    if bal is not None:
        print(f"Current balance: ${bal:.2f}")
        if not args.sandbox and bal < est:
            sys.exit("Balance is lower than the estimated cost. Add funds or use --limit.")
    if not args.yes and not args.sandbox:
        if input("Type yes to post these tasks: ").strip().lower() != "yes":
            sys.exit("Cancelled. Nothing was posted.")

    tasks = existing if args.force else []
    for s in surfaces:
        cfg = SURFACES[s]
        bodies = []
        for p in prompts:
            loc = LLM_LOCATION_CODE if cfg["location"] == "llm" else int(p.get("google_location_code") or LLM_LOCATION_CODE)
            for run in range(1, args.runs + 1):
                body = {
                    "keyword": p["prompt"],
                    "location_code": loc,
                    "language_code": LANGUAGE_CODE,
                    "priority": 1,
                    "tag": f"{p['id']}|{s}|{run}",
                }
                body.update(cfg["extra"])
                bodies.append(body)
        for i in range(0, len(bodies), POST_BATCH):
            chunk = bodies[i:i + POST_BATCH]
            resp = api.call("POST", cfg["post"], chunk)
            for t in resp.get("tasks", []):
                tag = (t.get("data") or {}).get("tag", "")
                pid, surf, run = (tag.split("|") + ["", "", ""])[:3]
                ok = t.get("status_code") == 20100
                tasks.append({
                    "task_id": t.get("id"),
                    "prompt_id": pid,
                    "surface": surf or s,
                    "run": int(run or 0),
                    "status": "pending" if ok else "post_error",
                    "message": t.get("status_message", ""),
                    "cost": t.get("cost", 0),
                    "posted_at": now(),
                })
                if not ok:
                    print(f"  ! {tag}: {t.get('status_code')} {t.get('status_message')}")
            print(f"  posted {len(chunk)} {s} tasks")
            save_tasks(d, tasks)

    spent = sum(t.get("cost") or 0 for t in tasks)
    print(f"\nPosted {sum(t['status'] == 'pending' for t in tasks)} tasks. Charged so far: ${spent:.4f}")
    print("Standard queue answers usually take 5-45 minutes. Next: python3 run_test.py fetch")


# --------------------------------------------------------------------------- fetch

def cmd_fetch(args, api, d):
    tasks = load_tasks(d)
    if not tasks:
        sys.exit("No tasks found. Run 'post' first.")
    deadline = time.time() + args.max_wait * 60
    lock = Lock()

    def fetch_one(t):
        path = SURFACES[t["surface"]]["get"].format(id=t["task_id"])
        try:
            resp = api.call("GET", path)
        except Exception as e:
            print(f"  ! {t['prompt_id']} {t['surface']} r{t['run']}: {e}")
            return
        task = (resp.get("tasks") or [{}])[0]
        code = task.get("status_code")
        if code == 20000:
            fname = f"{t['prompt_id']}_{t['surface']}_r{t['run']}.json"
            (d / "raw" / fname).write_text(json.dumps(task, indent=2, ensure_ascii=False), encoding="utf-8")
            with lock:
                t.update(status="done", file=fname, fetched_at=now())
        elif code not in PENDING_CODES:
            with lock:
                t.update(status="error", message=f"{code} {task.get('status_message', '')}", fetched_at=now())

    while True:
        pending = [t for t in tasks if t["status"] == "pending"]
        print(f"Checking {len(pending)} waiting tasks...")
        with ThreadPoolExecutor(max_workers=8) as pool:
            for i, _ in enumerate(pool.map(fetch_one, pending), 1):
                if i % 50 == 0:
                    print(f"  checked {i}/{len(pending)}")
                    with lock:
                        save_tasks(d, tasks)
        save_tasks(d, tasks)
        c = Counter(t["status"] for t in tasks)
        print(f"[{datetime.now().strftime('%H:%M:%S')}] done {c['done']}  waiting {c['pending']}  errors {c['error'] + c['post_error']}")
        if not c["pending"]:
            break
        if time.time() > deadline:
            print("Stopped waiting. Run 'fetch' again later to collect the rest (it's free).")
            break
        time.sleep(args.poll)
    if not any(t["status"] == "pending" for t in tasks):
        print("All tasks collected. Next: python3 run_test.py report")


# --------------------------------------------------------------------------- Bright Data

BD_API = "https://api.brightdata.com"
BD_PRICE = 0.0015   # $1.50 per 1,000 successful records on pay-as-you-go (5,000 free records a month)
BD_COUNTRY = "IN"
BD_SURFACES = {
    # surface: (dataset_id, function that builds one input row from a prompt)
    "chatgpt": ("gd_m7aof0k82r803d5bjm",
                lambda p: {"url": "https://chatgpt.com/", "prompt": p, "country": BD_COUNTRY, "web_search": True}),
    "gemini": ("gd_mbz66arm2mf9cu856y",
               lambda p: {"url": "https://gemini.google.com/", "prompt": p, "country": BD_COUNTRY}),
    "ai_mode": ("gd_mcswdt6z2elth3zqr2",
                lambda p: {"url": "https://www.google.com/", "prompt": p, "country": BD_COUNTRY, "hl": "en"}),
    "ai_overview": ("gd_mfz5x93lmsjjjylob",
                    lambda p: {"url": "https://www.google.com/", "keyword": p, "country": BD_COUNTRY, "language": "en"}),
}


class BrightDataApi:
    def __init__(self):
        self.key = os.environ.get("BRIGHTDATA_API_KEY") or getpass.getpass("Bright Data API key (hidden): ").strip()

    def call(self, method, path, body=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            BD_API + path, data=data, method=method,
            headers={"Authorization": "Bearer " + self.key, "Content-Type": "application/json"},
        )
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=180) as resp:
                    raw = resp.read().decode("utf-8")
                    try:
                        return json.loads(raw)
                    except json.JSONDecodeError:  # ndjson fallback
                        return [json.loads(line) for line in raw.splitlines() if line.strip()]
            except urllib.error.HTTPError as e:
                body_text = e.read().decode("utf-8", "replace")[:500]
                if e.code in (401, 403):
                    sys.exit(f"Bright Data rejected the API key ({e.code}). {body_text}")
                if e.code == 400:
                    raise RuntimeError(f"Bright Data said the request is invalid (400) on {path}: {body_text}")
                if attempt == 2:
                    raise RuntimeError(f"HTTP {e.code} on {path}: {body_text}")
            except urllib.error.URLError as e:
                if "CERTIFICATE_VERIFY_FAILED" in str(e):
                    sys.exit("SSL certificate error. On a Mac, run 'Install Certificates.command' "
                             "from your Python folder in Applications, then try again.")
                if attempt == 2:
                    raise
            time.sleep(5 * (attempt + 1))


def bd_source(c):
    if isinstance(c, str):
        url, title = c, ""
    else:
        url = c.get("url") or c.get("link") or c.get("href") or ""
        title = c.get("title") or c.get("source") or c.get("name") or ""
    try:
        dom = urlparse(url).netloc
    except Exception:
        dom = ""
    return {"domain": dom, "title": title, "url": url}


def bd_normalize(surface, rec):
    """Turn a Bright Data record into the same shape the report reads from DataForSEO."""
    if surface in ("chatgpt", "gemini"):
        text = rec.get("answer_text_markdown") or rec.get("answer_text") or ""
        q = rec.get("web_search_query") or []
        return {
            "markdown": text,
            "sources": [bd_source(c) for c in (rec.get("citations") or [])],
            "search_results": [bd_source(c) for c in (rec.get("search_sources") or [])],
            "fan_out_queries": [q] if isinstance(q, str) else [x for x in q if isinstance(x, str)],
            "model": rec.get("model") or "",
            "datetime": rec.get("prompt_sent_at") or rec.get("timestamp") or "",
        }
    if surface == "ai_mode":
        text = rec.get("answer_text_markdown") or rec.get("answer_text") or ""
        cites = rec.get("citations") or []
    else:  # ai_overview
        text = rec.get("aio_markdown") or rec.get("aio_text") or ""
        cites = rec.get("aio_citations") or []
    items = [{"type": "ai_overview", "markdown": text, "references": [bd_source(c) for c in cites]}] if text else []
    return {"items": items, "datetime": rec.get("timestamp") or ""}


def bd_index(rec):
    for v in (rec.get("index"), (rec.get("input") or {}).get("index") if isinstance(rec.get("input"), dict) else None):
        try:
            return int(v)
        except (TypeError, ValueError):
            pass
    return None


def cmd_post_bd(args, api, d):
    existing = load_tasks(d)
    if existing and not args.force:
        sys.exit(f"{d/'tasks.json'} already has {len(existing)} tasks. Run 'fetch --provider brightdata' to collect them, "
                 "or add --force to start a new set.")
    prompts = read_csv(HERE / "prompts.csv")[: args.limit or None]
    surfaces = args.surfaces
    n = len(prompts) * len(surfaces) * args.runs
    print(f"\nBright Data: {len(prompts)} prompts x {len(surfaces)} surfaces x {args.runs} runs = {n} records")
    print(f"Estimated cost: ${n * BD_PRICE:.2f} at pay-as-you-go (the 5,000 free records a month cover this)")
    if not args.yes and input("Type yes to start these jobs: ").strip().lower() != "yes":
        sys.exit("Cancelled. Nothing was started.")

    tasks = existing if args.force else []
    idx = max([t.get("index", 0) for t in tasks] + [0]) + 1
    for s in surfaces:
        dataset, make = BD_SURFACES[s]
        inputs, meta = [], []
        for p in prompts:
            for run in range(1, args.runs + 1):
                row = make(p["prompt"])
                row["index"] = str(idx) if s == "ai_overview" else idx
                inputs.append(row)
                meta.append((idx, p["id"], run))
                idx += 1
        try:
            resp = api.call("POST", f"/datasets/v3/trigger?dataset_id={dataset}&include_errors=true&format=json",
                            {"input": inputs})
            snap = resp.get("snapshot_id") if isinstance(resp, dict) else None
            msg = "" if snap else json.dumps(resp)[:300]
        except Exception as e:
            snap, msg = None, str(e)[:300]
        for i, pid, run in meta:
            tasks.append({
                "task_id": f"{snap}#{i}", "snapshot_id": snap, "index": i, "prompt_id": pid, "surface": s,
                "run": run, "status": "pending" if snap else "post_error", "message": msg,
                "cost": 0, "posted_at": now(),  # Bright Data bills only successful records
            })
        print(f"  {s}: " + (f"job {snap} started with {len(inputs)} prompts" if snap else f"FAILED - {msg}"))
        save_tasks(d, tasks)
    print("\nJobs usually take a few minutes. Next: python3 run_test.py fetch --provider brightdata")


def cmd_fetch_bd(args, api, d):
    tasks = load_tasks(d)
    if not tasks:
        sys.exit("No Bright Data jobs found. Run 'post --provider brightdata' first.")
    deadline = time.time() + args.max_wait * 60
    while True:
        snaps = sorted({t["snapshot_id"] for t in tasks if t["status"] == "pending"})
        for snap in snaps:
            mine = [t for t in tasks if t["snapshot_id"] == snap and t["status"] == "pending"]
            try:
                prog = api.call("GET", f"/datasets/v3/progress/{snap}")
            except Exception as e:
                print(f"  ! progress check failed for {snap}: {e}")
                continue
            status = (prog or {}).get("status", "") if isinstance(prog, dict) else ""
            if status in ("failed", "canceled"):
                for t in mine:
                    t.update(status="error", message=f"job {status}: {prog.get('error_message', '')}", fetched_at=now())
                continue
            if status != "ready":
                continue
            try:
                data = api.call("GET", f"/datasets/v3/snapshot/{snap}?format=json")
            except Exception as e:
                print(f"  ! download failed for {snap}: {e}")
                continue
            if isinstance(data, dict):  # still building, or an error object
                continue
            by_idx, unindexed = {}, []
            for rec in data:
                i = bd_index(rec)
                (by_idx.__setitem__(i, rec) if i is not None else unindexed.append(rec))
            if unindexed:  # fallback: match by prompt text, in run order
                pool = defaultdict(list)
                for rec in unindexed:
                    pool[(rec.get("prompt") or rec.get("keyword") or "").strip().lower()].append(rec)
                prompts = {p["id"]: p["prompt"].strip().lower() for p in read_csv(HERE / "prompts.csv")}
                for t in sorted(mine, key=lambda x: x["run"]):
                    lst = pool.get(prompts.get(t["prompt_id"], ""), [])
                    if lst and t["index"] not in by_idx:
                        by_idx[t["index"]] = lst.pop(0)
            for t in mine:
                rec = by_idx.get(t["index"])
                if rec is None:
                    t.update(status="error", message="no record returned", fetched_at=now())
                elif rec.get("error") or rec.get("error_code"):
                    t.update(status="error", message=f"{rec.get('error_code', '')} {rec.get('error', '')}"[:200],
                             fetched_at=now())
                else:
                    fname = f"{t['prompt_id']}_{t['surface']}_r{t['run']}.json"
                    task = {"provider": "brightdata", "result": [bd_normalize(t["surface"], rec)], "raw": rec}
                    (d / "raw" / fname).write_text(json.dumps(task, indent=2, ensure_ascii=False), encoding="utf-8")
                    t.update(status="done", file=fname, fetched_at=now(), cost=BD_PRICE)
        save_tasks(d, tasks)
        c = Counter(t["status"] for t in tasks)
        print(f"[{datetime.now().strftime('%H:%M:%S')}] done {c['done']}  waiting {c['pending']}  errors {c['error'] + c['post_error']}")
        if not c["pending"]:
            break
        if time.time() > deadline:
            print("Stopped waiting. Run 'fetch --provider brightdata' again later to collect the rest.")
            break
        time.sleep(args.poll)
    if not any(t["status"] == "pending" for t in tasks):
        print("All jobs collected. Next: python3 run_test.py report --provider brightdata")


# --------------------------------------------------------------------------- parsing

BOLD = re.compile(r"\*\*([^*\n]{2,70})\*\*(?!\s*\\?:)")  # bold text that isn't a "Label:" heading
SKIP_WORDS = re.compile(r"^(best|top|rating|location|specialties|website|phone|note|tip|why|how|what|which|for |pros|cons|price|budget|step|google maps|\d)", re.I)


def looks_like_name(s):
    s = s.strip()
    if not s or s.endswith((":", "\\:", "?")) or SKIP_WORDS.match(s):
        return False
    if s[0].islower() or len(s.split()) > 4:
        return False
    if len(s) <= 4 and s.isupper():  # SEO, PPC, B2B ...
        return False
    return True


def norm_domain(d):
    d = (d or "").lower().strip()
    return d[4:] if d.startswith("www.") else d


def answer_text(surface, result):
    if surface in ("chatgpt", "gemini"):
        return result.get("markdown") or ""
    for it in result.get("items") or []:
        if it.get("type") == "ai_overview":
            return it.get("markdown") or ""
    return ""


def citations(surface, result):
    """Sources the answer cites. Google Business Profile citations show as gbp:<name>."""
    out = []

    def add(ref):
        dom = norm_domain(ref.get("domain"))
        title = (ref.get("title") or "").strip()
        if dom in ("google.com", "") and title:
            out.append("gbp:" + title[:60])
        elif dom:
            out.append(dom)

    if surface in ("chatgpt", "gemini"):
        for s in result.get("sources") or []:
            add(s)
    else:
        for it in result.get("items") or []:
            if it.get("type") != "ai_overview":
                continue
            for ref in it.get("references") or []:
                add(ref)
            for sub in it.get("items") or []:
                for ref in sub.get("references") or []:
                    add(ref)
    seen, uniq = set(), []
    for x in out:
        if x not in seen:
            seen.add(x)
            uniq.append(x)
    return uniq


def searched_domains(surface, result):
    if surface != "chatgpt":
        return []
    return list(dict.fromkeys(norm_domain(r.get("domain")) for r in result.get("search_results") or [] if r.get("domain")))


def candidate_names(surface, result, text):
    """Names that look like brands, for spotting brands missing from brands.csv."""
    names = []
    if surface == "chatgpt":
        names += [b.get("title", "") for b in result.get("brand_entities") or []]
        for it in result.get("items") or []:
            if it.get("type") == "chat_gpt_local_businesses":
                names += [x.get("title", "") for x in it.get("items") or []]
    names += BOLD.findall(text)
    for line in text.splitlines():  # first column of markdown tables
        if line.startswith("|") and not re.match(r"^\|\s*:?-", line):
            cell = line.strip("|").split("|")[0].strip().strip("*").strip()
            if cell.lower() not in ("agency", "brand", "product", "name", "crm", "company", "tool"):
                names.append(cell)
    names = [html.unescape(n).replace("\\", "").strip() for n in names if n]
    return list(dict.fromkeys(n for n in names if looks_like_name(n)))


def build_matchers(brand_rows):
    by_cat = defaultdict(list)
    for b in brand_rows:
        aliases = [b["brand"]] + [a for a in (b.get("aliases") or "").split("|") if a.strip()]
        flags = 0 if (b.get("match_case") or "no").strip().lower() == "yes" else re.I
        pats = [re.compile(r"(?<!\w)" + re.escape(a.strip()) + r"(?!\w)", flags) for a in aliases]
        by_cat[b["category"]].append((b["brand"], pats))
    return by_cat


def find_brands(text, matchers):
    hits = []
    for brand, pats in matchers:
        pos = [m.start() for p in pats for m in [p.search(text)] if m]
        if pos:
            hits.append((min(pos), brand))
    return [b for _, b in sorted(hits)]


def jaccard(a, b):
    a, b = set(a), set(b)
    return len(a & b) / len(a | b) if (a | b) else 1.0


# --------------------------------------------------------------------------- report

def cmd_report(args, api, d):
    tasks = load_tasks(d)
    prompts = {p["id"]: p for p in read_csv(HERE / "prompts.csv")}
    matchers = build_matchers(read_csv(HERE / "brands.csv"))

    rows = []
    for t in tasks:
        p = prompts.get(t["prompt_id"], {})
        row = {
            "prompt_id": t["prompt_id"], "category": p.get("category", ""), "language": p.get("language", ""),
            "prompt": p.get("prompt", ""), "surface": t["surface"], "run": t["run"], "task_id": t["task_id"],
            "status": t["status"], "message": t.get("message", ""),
        }
        if t["status"] == "done":
            task = json.loads((d / "raw" / t["file"]).read_text(encoding="utf-8"))
            result = (task.get("result") or [{}])[0] or {}
            text = answer_text(t["surface"], result)
            cats = matchers.get(p.get("category", ""), [])
            brands = find_brands(text, cats)
            cands = candidate_names(t["surface"], result, text)
            known_lower = {b.lower() for b, _ in cats}
            new_names = [c for c in cands if not find_brands(c, cats) and c.lower() not in known_lower]
            cites = citations(t["surface"], result)
            row.update({
                "captured_at": result.get("datetime", ""),
                "model": result.get("model", ""),
                "answer_present": "yes" if text.strip() else "no",
                "answer_chars": len(text),
                "brands": "; ".join(brands),
                "brand_count": len(brands),
                "first_brand": brands[0] if brands else "",
                "cited_sources": "; ".join(cites),
                "cited_count": len(cites),
                "searched_domains": "; ".join(searched_domains(t["surface"], result)),
                "fan_out_queries": "; ".join(result.get("fan_out_queries") or []),
                "names_not_in_brand_list": "; ".join(new_names),
                "answer_start": re.sub(r"\s+", " ", text)[:300],
                "file": t["file"],
            })
        rows.append(row)

    fields = ["prompt_id", "category", "language", "prompt", "surface", "run", "status", "message", "captured_at",
              "model", "answer_present", "answer_chars", "brand_count", "first_brand", "brands", "cited_count",
              "cited_sources", "searched_domains", "fan_out_queries", "names_not_in_brand_list", "answer_start",
              "task_id", "file"]
    write_csv(d / "results.csv", rows, fields)

    # one row per prompt x surface: how often each brand/source appeared across the runs
    groups = defaultdict(list)
    for r in rows:
        groups[(r["prompt_id"], r["surface"])].append(r)
    summary = []
    for (pid, s), rs in sorted(groups.items()):
        ok = [r for r in rs if r["status"] == "done"]
        ans = [r for r in ok if r.get("answer_present") == "yes"]
        n = len(ans)
        bsets = [[b for b in r["brands"].split("; ") if b] for r in ans]
        bc = Counter(b for bs in bsets for b in set(bs))
        cc = Counter(c for r in ans for c in set(x for x in r["cited_sources"].split("; ") if x))
        nc = Counter(c for r in ans for c in set(x for x in r["names_not_in_brand_list"].split("; ") if x))
        pairs = list(combinations(bsets, 2))
        p = prompts.get(pid, {})
        summary.append({
            "prompt_id": pid, "category": p.get("category", ""), "language": p.get("language", ""),
            "prompt": p.get("prompt", ""), "surface": s,
            "runs_ok": f"{len(ok)}/{len(rs)}",
            "answers_present": f"{n}/{len(ok)}" if ok else "0/0",
            "runs_with_sources": f"{sum(1 for r in ans if r['cited_count'])}/{n}" if n else "",
            "brand_consistency": f"{sum(jaccard(a, b) for a, b in pairs) / len(pairs):.2f}" if pairs else "",
            "brands_by_frequency": "; ".join(f"{b} ({c}/{n})" for b, c in bc.most_common()),
            "sources_by_frequency": "; ".join(f"{x} ({c}/{n})" for x, c in cc.most_common(10)),
            "names_to_review": "; ".join(f"{x} ({c}/{n})" for x, c in nc.most_common(10)),
        })
    sfields = ["prompt_id", "category", "language", "prompt", "surface", "runs_ok", "answers_present",
               "runs_with_sources", "brand_consistency", "brands_by_frequency", "sources_by_frequency", "names_to_review"]
    write_csv(d / "summary.csv", summary, sfields)

    # one row per surface: is the data usable?
    overview = []
    for s in SURFACES:
        rs = [r for r in rows if r["surface"] == s]
        if not rs:
            continue
        ok = [r for r in rs if r["status"] == "done"]
        ans = [r for r in ok if r.get("answer_present") == "yes"]
        cons = [float(x["brand_consistency"]) for x in summary if x["surface"] == s and x["brand_consistency"]]
        overview.append({
            "surface": s,
            "tasks": len(rs),
            "collected": len(ok),
            "failed": len(rs) - len(ok),
            "answer_present_pct": f"{100 * len(ans) / len(ok):.0f}%" if ok else "",
            "answers_with_sources_pct": f"{100 * sum(1 for r in ans if r['cited_count']) / len(ans):.0f}%" if ans else "",
            "avg_brands_per_answer": f"{sum(r['brand_count'] for r in ans) / len(ans):.1f}" if ans else "",
            "avg_brand_consistency": f"{sum(cons) / len(cons):.2f}" if cons else "",
            "models_seen": "; ".join(sorted({r["model"] for r in ans if r.get("model")})),
            "cost_usd": f"{sum(t.get('cost') or 0 for t in tasks if t['surface'] == s):.4f}",
        })
    ofields = ["surface", "tasks", "collected", "failed", "answer_present_pct", "answers_with_sources_pct",
               "avg_brands_per_answer", "avg_brand_consistency", "models_seen", "cost_usd"]
    write_csv(d / "surface_overview.csv", overview, ofields)

    print("\nSurface overview")
    for o in overview:
        print(f"  {o['surface']:<12} collected {o['collected']}/{o['tasks']}  answers {o['answer_present_pct']:>4}  "
              f"with sources {o['answers_with_sources_pct']:>4}  brands/answer {o['avg_brands_per_answer']:>4}  "
              f"consistency {o['avg_brand_consistency']:>4}  cost ${o['cost_usd']}")
    print(f"\nWrote {d/'results.csv'}, {d/'summary.csv'} and {d/'surface_overview.csv'}")


# --------------------------------------------------------------------------- compare

def parse_freq(value):
    """'ROI Hunt (3/3); EZ Rankings (1/3)' -> {'ROI Hunt': (3, 3), 'EZ Rankings': (1, 3)}"""
    out = {}
    for part in [x for x in (value or "").split("; ") if x]:
        m = re.match(r"(.*) \((\d+)/(\d+)\)$", part)
        if m:
            out[m.group(1)] = (int(m.group(2)), int(m.group(3)))
    return out


def cmd_compare(args):
    live = json.loads((HERE / "live_checks.json").read_text(encoding="utf-8"))
    checks = live["checks"]
    providers = [("DataForSEO", HERE / "output"), ("Bright Data", HERE / "output_brightdata")]
    rows, summaries = [], {}
    for name, d in providers:
        if not (d / "summary.csv").exists():
            print(f"(No {name} report yet. Run its 'report' step first.)")
            continue
        summ = {(r["prompt_id"], r["surface"]): r for r in read_csv(d / "summary.csv")}
        over = {r["surface"]: r for r in read_csv(d / "surface_overview.csv")} if (d / "surface_overview.csv").exists() else {}
        summaries[name] = summ
        for s in SURFACES:
            cov = n = hit = st = 0
            for pid, surfs in checks.items():
                live_brands = surfs.get(s)
                if live_brands is None or (pid, s) not in summ:
                    continue
                api_brands = parse_freq(summ[(pid, s)]["brands_by_frequency"])
                cov += sum(1 for b in live_brands if b in api_brands)
                n += len(live_brands)
                stable = [b for b, (k, m) in api_brands.items() if m and k == m]
                hit += sum(1 for b in stable if b in live_brands)
                st += len(stable)
            o = over.get(s, {})
            rows.append({
                "provider": name, "surface": s,
                "live_brands_found_by_api": f"{cov}/{n} = {100 * cov / n:.0f}%" if n else "",
                "every_run_brands_seen_live": f"{hit}/{st} = {100 * hit / st:.0f}%" if st else "",
                "answers_present": o.get("answer_present_pct", ""),
                "answers_with_sources": o.get("answers_with_sources_pct", ""),
                "avg_brands_per_answer": o.get("avg_brands_per_answer", ""),
                "run_to_run_consistency": o.get("avg_brand_consistency", ""),
                "failed": o.get("failed", ""),
                "cost_usd": o.get("cost_usd", ""),
            })
    if len(summaries) == 2:  # how much the two providers agree with each other, prompt by prompt
        a, b = summaries.values()
        for s in SURFACES:
            js = []
            for key in a:
                if key[1] != s or key not in b:
                    continue
                x, y = set(parse_freq(a[key]["brands_by_frequency"])), set(parse_freq(b[key]["brands_by_frequency"]))
                if x | y:
                    js.append(len(x & y) / len(x | y))
            for r in rows:
                if r["surface"] == s:
                    r["agreement_between_providers"] = f"{sum(js) / len(js):.2f}" if js else ""
    fields = ["provider", "surface", "live_brands_found_by_api", "every_run_brands_seen_live", "answers_present",
              "answers_with_sources", "avg_brands_per_answer", "run_to_run_consistency", "agreement_between_providers",
              "failed", "cost_usd"]
    write_csv(HERE / "comparison.csv", rows, fields)
    print(f"\nLive checks: {len(checks)} prompts checked in a logged-out browser ({live.get('checked_on', '')})\n")
    for s in SURFACES:
        print(s)
        for r in [r for r in rows if r["surface"] == s]:
            print(f"  {r['provider']:<12} live brands found {r['live_brands_found_by_api'] or '-':<14} "
                  f"every-run brands seen live {r['every_run_brands_seen_live'] or '-':<14} "
                  f"sources {r['answers_with_sources'] or '-':>4}  consistency {r['run_to_run_consistency'] or '-':>4}  "
                  f"failed {r['failed'] or '0':>3}  cost ${r['cost_usd'] or '-'}")
    print(f"\nWrote {HERE / 'comparison.csv'}")


# --------------------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description="AEO data test for DataForSEO and Bright Data")
    ap.add_argument("command", choices=["post", "fetch", "report", "all", "compare"])
    ap.add_argument("--provider", choices=["dataforseo", "brightdata"], default="dataforseo")
    ap.add_argument("--sandbox", action="store_true", help="DataForSEO only: use the free sandbox (dummy data)")
    ap.add_argument("--limit", type=int, default=0, help="only use the first N prompts")
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--surfaces", default="chatgpt,gemini,ai_overview,ai_mode")
    ap.add_argument("--yes", action="store_true", help="don't ask for confirmation before starting")
    ap.add_argument("--force", action="store_true", help="post again even if tasks already exist")
    ap.add_argument("--poll", type=int, default=60, help="seconds between fetch rounds")
    ap.add_argument("--max-wait", type=int, default=90, help="minutes to keep waiting in fetch")
    args = ap.parse_args()
    args.surfaces = [s.strip() for s in args.surfaces.split(",") if s.strip()]
    bad = [s for s in args.surfaces if s not in SURFACES]
    if bad:
        sys.exit(f"Unknown surface(s): {bad}. Use: {', '.join(SURFACES)}")

    if args.command == "compare":
        cmd_compare(args)
        return

    if args.provider == "brightdata":
        if args.sandbox:
            sys.exit("Bright Data has no sandbox. Use '--limit 1 --runs 1' for a small trial (it uses free records).")
        d = HERE / "output_brightdata"
        (d / "raw").mkdir(parents=True, exist_ok=True)
        api = None if args.command == "report" else BrightDataApi()
        if args.command in ("post", "all"):
            cmd_post_bd(args, api, d)
        if args.command in ("fetch", "all"):
            cmd_fetch_bd(args, api, d)
        if args.command in ("report", "all"):
            cmd_report(args, api, d)
        return

    d = out_dir(args.sandbox)
    api = None if args.command == "report" else Api(args.sandbox)
    if args.command in ("post", "all"):
        cmd_post(args, api, d)
    if args.command in ("fetch", "all"):
        cmd_fetch(args, api, d)
    if args.command in ("report", "all"):
        cmd_report(args, api, d)


if __name__ == "__main__":
    main()
