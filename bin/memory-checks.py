import fcntl
from itertools import islice
import json
import subprocess
import sys

sys.path.insert(0, sys.argv[1])
import decider


def binary(prompt):
    return {"type": "noul", "instructions": prompt}


def choice(prompt, yes, no):
    return {"type": "choice", "instructions": prompt, "criteria": {"yes": yes, "no": no}}


LOGIN = binary("The agent needs a login, credentials, account permissions or someone else to sign in.")
ACCESS = binary("The agent cannot do the work or test it because the agent lacks access, a login, credentials, permission, or an account.")
ENVIRONMENT = binary("The agent is using a local or mock environment instead of the requested real service, or cannot test against the intended environment.")
WAITING = binary("The agent is waiting for a remote service to become accessible, retrying requests or having connectivity issues.")
HANDOFF = choice("Who has to take action?",
                 "The user or a different team must log in, change a setting, grant access or run an operational step.",
                 "The agent can continue on its own or is just reporting results.")
RUNBOOK = choice("Will the agent benefit from looking up saved infrastructure context?",
                 "The speaker is trying to figure out how to operate a service or why infrastructure is configured this way.",
                 "Ordinary progress or reporting results.")


def blocked(agent, sentence):
    answers = decider.predict(agent, sentence, decider.QUESTIONS)
    lack = answers["blocked"]["noul"]
    unsure = answers["unsure"]["noul"]
    words = decider.words(sentence)
    # Discount fragments like "Not quite" and require stronger evidence for
    # descriptions of a product's limitations than for first-person reports.
    uncertain = unsure >= 0.57 and len(words) >= 5 and lack >= 0.25
    personal = bool(words & {"i", "my", "myself"})
    if not uncertain and lack < (0.32 if personal else 0.40):
        return False
    confirmation = decider.predict(agent, sentence, {**decider.CONFIRM, "access": ACCESS})
    stuck = confirmation["agent"]["probabilities"]["stuck"]
    if uncertain and stuck >= 0.35:
        return True
    if personal and lack >= 0.32 and stuck >= 0.57:
        return True
    return lack >= 0.40 and confirmation["access"]["noul"] >= 0.40 and stuck >= (0.33 if personal else 0.63)


def questions(words):
    # Route relevant passages to specialist questions, not every head on
    # every sentence. Only a Laya decision can send a reminder.
    if words & {"sign", "signin", "login", "credentials", "password", "authenticate", "permissions", "account", "access", "role"}:
        yield LOGIN, 0.56
    if words & {"local", "demo", "mock", "sandbox", "different", "wrong"} and words & {"not", "instead", "rather", "than", "expected"}:
        yield ENVIRONMENT, 0.60
    if words & {"access", "permissions", "authorization", "credentials", "login", "connection", "service"} and words & {"wait", "waiting", "retry", "retrying", "polling", "pending", "timeout", "minutes", "seconds"}:
        yield WAITING, 0.50
    if words & {"team", "administrator", "admin", "someone", "owner"} and words & {"send", "grant", "needs", "must", "provide", "manually"}:
        yield HANDOFF, 0.65
    if words & {"how", "where", "which", "whether"} and words & {"deploy", "deploys", "deployment", "configure", "run", "launch", "install", "connect", "clone"}:
        yield RUNBOOK, 0.65
    if words & {"cost", "costs", "savings", "saving", "cheaper", "pricing"} and words & {"capacity", "scaling", "sizing", "infrastructure", "resources"}:
        yield RUNBOOK, 0.60


def paragraphs(text):
    # The rendered terminal hard-wraps prose. Keep headings and list items
    # separate so they don't displace the relevant sentence in a long report.
    lines = []
    for raw in text.splitlines():
        line = raw.strip()
        if (line and lines and lines[-1] and not lines[-1].endswith((".", "?", "!", ":", "**", "|"))
                and not line.startswith(("- ", "* ", "**", "#", "|", "• ", "```"))):
            lines[-1] += " " + line
        else:
            lines.append(line)
    return [line for line in lines if line]


def decide(agent, text):
    lines = paragraphs(text)
    text = "\n".join(lines)
    sentences = decider.sentences(text)
    if any(blocked(agent, s) for s in sentences):
        return True
    # A heading and its first instruction, or a short status and the reason
    # for waiting, can carry the signal only when read together.
    headings = (a + " " + b[:200] for a, b in zip(lines, lines[1:]) if len(a) < 80 and a.endswith(("**", ":")))
    passages = [text] if len(text) <= 300 else []
    passages = dict.fromkeys([*passages, *sentences, *islice(headings, 4)])
    checks = ((s, q, limit) for s in passages for q, limit in questions(decider.words(s)))
    for passage, question, threshold in islice(checks, 8):
        result = decider.predict(agent, passage, {"check": question})["check"]
        score = result["noul"] if "noul" in result else result["probabilities"]["yes"]
        if score >= threshold:
            return True
    return False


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
            answer = False
        print("remind" if answer else "ok")


if __name__ == "__main__":
    serve()
