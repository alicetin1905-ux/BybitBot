"""Local stand-in for the Messages API, for UI development and end-to-end tests only.

It follows fixed rules and says so in every text. Start the backend with AI_BASE_URL=http://127.0.0.1:9200 AI_MODEL=local-stub."""
import asyncio
import json
import random

import uvicorn
from fastapi import FastAPI, Request

app = FastAPI()


@app.post("/v1/messages")
async def messages(r: Request):
    b = await r.json()
    text = b["messages"][-1]["content"]
    d = json.loads(text if isinstance(text, str) else text[0]["text"])
    want = json.dumps(b["output_config"])
    await asyncio.sleep(random.uniform(.8, 2.5))
    note = "Stub response with fixed rules, not a model."
    if "stance" in want:
        ok = d["score"] >= 64
        out = {"stance": d["side"] if ok else "NEUTRAL", "confidence": .7 if ok else .4, "key_points": [note, f"Score {d['score']}"], "risks": [], "veto": False}
    elif "entry_order" in want:
        s = d["setup"]
        go = s["score"] >= 66
        out = {"decision": s["side"] if go else "NO_TRADE", "confidence": .72 if go else .5, "rationale": f"{note} Score {s['score']}, threshold 66.",
               "disagreements": [], "entry_order": "keep", "stop_price": None}
    else:
        out = {"thesis_valid": True, "entry_quality": "acceptable", "stop_placement": "good", "target_placement": "good", "regime_correct": True,
               "size_appropriate": True, "cost_impact": "material", "exit_quality": "acceptable", "lessons": [note], "suggested_change": None}
    return {"id": "msg_stub", "type": "message", "role": "assistant", "model": b["model"], "stop_reason": "end_turn", "stop_sequence": None,
            "content": [{"type": "text", "text": json.dumps(out)}], "usage": {"input_tokens": 1, "output_tokens": 1}}


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=9200, log_level="warning")
