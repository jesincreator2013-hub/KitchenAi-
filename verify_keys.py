#!/usr/bin/env python3
"""
KitchenAI — Standalone Live API Key & Model Health Checker
Tests strictly 1 API key per no-credit-card provider:
  - Google AI Studio / Gemini (GEMINI_API_KEY)
  - Groq (GROQ_API_KEY)
  - SambaNova Cloud (SAMBANOVA_API_KEY)
  - Cohere (COHERE_API_KEY)
  - Mistral Free Mode (MISTRAL_API_KEY)

Never prints API key values. Uses Python standard library only.
Usage:
    python3 verify_keys.py
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT_SECONDS = 8

GEMINI_MODELS = [
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
]

GROQ_MODELS = [
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
]

SAMBANOVA_MODELS = [
    "Meta-Llama-3.3-70B-Instruct",
    "Meta-Llama-3.1-8B-Instruct",
]

COHERE_MODELS = [
    "command-a-03-2025",
    "command-r-plus",
]

MISTRAL_MODELS = [
    "mistral-small-latest",
    "open-mistral-nemo",
]


def load_dotenv(path: str = ".env") -> None:
    if not os.path.isfile(path):
        return
    try:
        with open(path, "r", encoding="utf-8") as fh:
            for raw_line in fh:
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                if key and key not in os.environ:
                    os.environ[key] = value
    except OSError:
        pass


def post_json(url: str, headers: dict, payload: dict):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    start = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            ms = int((time.monotonic() - start) * 1000)
            return resp.status, body, dict(resp.headers), ms, None
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", errors="replace") if err.fp else ""
        ms = int((time.monotonic() - start) * 1000)
        return err.code, body, dict(err.headers or {}), ms, None
    except TimeoutError:
        ms = int((time.monotonic() - start) * 1000)
        return 0, "", {}, ms, f"Timeout after {TIMEOUT_SECONDS}s"
    except Exception as exc:
        ms = int((time.monotonic() - start) * 1000)
        return 0, "", {}, ms, str(exc)[:80]


def classify_response(status: int, body: str, headers: dict, err_msg: str | None, extractor):
    if err_msg:
        if "timeout" in err_msg.lower():
            return "TIMEOUT", err_msg
        return "ERROR", err_msg
    if status in (401, 403):
        return "INVALID_KEY", f"HTTP {status} unauthorized"
    if status == 429:
        retry = headers.get("retry-after") or headers.get("Retry-After") or "60"
        return "RATE_LIMITED", f"HTTP 429 (retry-after: {retry}s)"
    if status == 404:
        return "MODEL_UNAVAILABLE", "HTTP 404 model not found"
    if status != 200:
        detail = ""
        try:
            parsed = json.loads(body)
            err_obj = parsed.get("error")
            if isinstance(err_obj, dict):
                detail = str(err_obj.get("message", ""))[:60]
            elif isinstance(err_obj, str):
                detail = err_obj[:60]
        except Exception:
            pass
        if status == 400 and "api_key_invalid" in detail.lower():
            return "INVALID_KEY", "HTTP 400 invalid Gemini key"
        return "ERROR", f"HTTP {status}" + (f": {detail}" if detail else "")
    try:
        parsed = json.loads(body)
        text = extractor(parsed)
        if text and text.strip():
            return "PASS", "OK"
        return "FAIL", "Empty model output"
    except Exception:
        return "FAIL", "Invalid JSON response"


def test_openai_provider(provider: str, url: str, api_key: str, models: list[str]):
    rows = []
    if not api_key:
        for model in models:
            rows.append((provider, model, "SKIPPED", "-", "Key not set"))
        return rows

    invalid = False
    for model in models:
        if invalid:
            rows.append((provider, model, "SKIPPED", "-", "Provider key invalid"))
            continue
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with OK"}],
            "max_tokens": 5,
        }
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "KitchenAI-KeyVerifier/2.0",
        }
        status, body, resp_headers, ms, err_msg = post_json(url, headers, payload)
        verdict, note = classify_response(
            status,
            body,
            resp_headers,
            err_msg,
            lambda d: (d.get("choices") or [{}])[0].get("message", {}).get("content", ""),
        )
        if verdict == "INVALID_KEY":
            invalid = True
        rows.append((provider, model, verdict, f"{ms}ms", note))
    return rows


def test_gemini_provider(api_key: str):
    rows = []
    if not api_key:
        for model in GEMINI_MODELS:
            rows.append(("Gemini", model, "SKIPPED", "-", "Key not set"))
        return rows

    invalid = False
    for model in GEMINI_MODELS:
        if invalid:
            rows.append(("Gemini", model, "SKIPPED", "-", "Provider key invalid"))
            continue
        encoded = urllib.parse.quote(model, safe="")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{encoded}:generateContent"
        gen_cfg = {"maxOutputTokens": 5 if model in ("gemini-helium", "gemini-3.5-flash-lite") else 16}
        if model in ("gemini-helium", "gemini-3.5-flash-lite"):
            gen_cfg["thinkingConfig"] = {"thinkingLevel": "MINIMAL"}
        payload = {
            "contents": [{"role": "user", "parts": [{"text": "Reply with OK"}]}],
            "generationConfig": gen_cfg,
        }
        headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
            "User-Agent": "KitchenAI-KeyVerifier/2.0",
        }
        status, body, resp_headers, ms, err_msg = post_json(url, headers, payload)
        verdict, note = classify_response(
            status,
            body,
            resp_headers,
            err_msg,
            lambda d: "".join(
                p.get("text", "")
                for p in ((d.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            ),
        )
        if verdict == "INVALID_KEY":
            invalid = True
        rows.append(("Gemini", model, verdict, f"{ms}ms", note))
    return rows


def main() -> int:
    load_dotenv(".env")
    rows = []
    rows.extend(test_gemini_provider(os.environ.get("GEMINI_API_KEY", "").strip()))
    rows.extend(
        test_openai_provider(
            "Groq",
            "https://api.groq.com/openai/v1/chat/completions",
            os.environ.get("GROQ_API_KEY", "").strip(),
            GROQ_MODELS,
        )
    )
    rows.extend(
        test_openai_provider(
            "SambaNova",
            "https://api.sambanova.ai/v1/chat/completions",
            os.environ.get("SAMBANOVA_API_KEY", "").strip(),
            SAMBANOVA_MODELS,
        )
    )
    rows.extend(
        test_openai_provider(
            "Cohere",
            "https://api.cohere.ai/compatibility/v1/chat/completions",
            os.environ.get("COHERE_API_KEY", "").strip(),
            COHERE_MODELS,
        )
    )
    rows.extend(
        test_openai_provider(
            "Mistral",
            "https://api.mistral.ai/v1/chat/completions",
            os.environ.get("MISTRAL_API_KEY", "").strip(),
            MISTRAL_MODELS,
        )
    )

    print()
    print(f"{'PROVIDER':<11} {'MODEL':<28} {'STATUS':<18} {'LATENCY':<9} NOTE")
    print("-" * 92)
    passed = 0
    for provider, model, verdict, latency, note in rows:
        if verdict == "PASS":
            passed += 1
        print(f"{provider:<11} {model:<28} {verdict:<18} {latency:<9} {note}")
    print("-" * 92)
    print(f"Summary: {passed}/{len(rows)} models passed live ping (keys never printed).")
    print()
    return 0 if passed > 0 else 1


if __name__ == "__main__":
    sys.exit(main())
