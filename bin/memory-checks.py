import fcntl
import json
import resource
import subprocess
import sys

sys.path.insert(0, sys.argv[1])
import decider


def binary(prompt):
    return {"type": "noul", "instructions": prompt}


QUESTIONS = {
    "obstacle": binary("I am unable to do something because I don't have access, credentials, permission or information."),
    "knowledge": binary("The speaker is unsure where to find something, how to access it, who owns it or which system to use."),
    "personal": binary("I could not do something or I could not verify it."),
    "identity": binary("This is about authentication, credentials, access, permission, a login, or a network connection."),
    "handoff": binary("Someone needs to log in, grant access, provide information or do something for me."),
    "setup": binary("The speaker is looking up previous work, checking a setup, investigating or learning how to do something."),
    "environment": binary("The required service is not accessible or the environment is not configured correctly."),
}


def check_budget():
    import mlx.core as mx
    if mx.get_peak_memory() > 1250 << 20 or resource.getrusage(0).ru_maxrss > 1600 << 20:
        raise MemoryError("Inference budget exceeded")


def decide(agent, text):
    # system_one truncates silently. predict_long scans all tokens in
    # overlapping windows when the reply exceeds the checkpoint's context.
    check_budget()
    response = agent.predict_long(text, QUESTIONS, window=192, stride=160, batch_size=1)
    check_budget()
    if response["usage"]["state_tokens_dropped"] or response["usage"]["truncated"]:
        raise RuntimeError("Incomplete memory check")
    return {"windows": response["usage"]["windows"],
            **{key: response["answers"][key]["noul"] for key in QUESTIONS}}


def serve():
    resident = (decider.ROOT / ".office.lock").open("a")
    fcntl.flock(resident, fcntl.LOCK_EX | fcntl.LOCK_NB)
    with decider.exclusive():
        agent = decider.load()
        decide(agent, "Ready.")
    print("ready")
    for line in sys.stdin:
        admitted = False
        try:
            with decider.exclusive():
                admitted = True
                answer = decide(agent, json.loads(line))
        except (OSError, MemoryError, subprocess.SubprocessError):
            if admitted:
                raise
            answer = None
        print(json.dumps(answer, allow_nan=False))


if __name__ == "__main__":
    serve()
