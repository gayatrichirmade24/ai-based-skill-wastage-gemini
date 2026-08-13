"""Small Gemini REST client used by the mock-interview module.

The API key stays on the FastAPI server and is never sent to the React app.
"""
import json
import os
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


class GeminiError(Exception):
    pass


def is_configured() -> bool:
    return bool(os.getenv("GEMINI_API_KEY"))


def generate_json(prompt: str, schema: dict) -> dict:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise GeminiError("GEMINI_API_KEY is not configured on the backend.")

    model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    body = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": schema,
        },
    }
    request = Request(
        endpoint,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        method="POST",
    )
    try:
        with urlopen(request, timeout=45) as response:
            payload = json.loads(response.read().decode("utf-8"))
        text = payload["candidates"][0]["content"]["parts"][0]["text"]
        return json.loads(text)
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise GeminiError(f"Gemini request failed ({exc.code}): {detail}") from exc
    except (URLError, KeyError, IndexError, json.JSONDecodeError) as exc:
        raise GeminiError("Gemini did not return a valid structured response. Please try again.") from exc
