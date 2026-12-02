# ==============================================================================
# diag.py — diagnóstico de reinício e memória | EcoBreath
#
# Guarda em data/diag.json:
#   * motivo do último boot (reset_cause): power, watchdog, software ou pino;
#   * as últimas N medições de memória livre antes de cada envio à nuvem.
# O arquivo sobrevive a reinícios, então depois de um travamento dá para ver
# o motivo e a memória logo antes dele.
# ==============================================================================
import machine
import gc
import ujson
import os
from config import CONFIG_DIR

DIAG_FILE = CONFIG_DIR + "/diag.json"
MAX_MEM_SAMPLES = 20

_REASONS = {
    0: "pwron",        # ligada da tomada / USB
    1: "pin",          # botão de reset físico
    2: "soft",         # machine.reset() ou soft reset
    3: "watchdog",     # watchdog estourou: o código travou
    4: "deepsleep",
    5: "wdt_soft",
}

_state = {"boot_reason": "?", "boots": 0, "mem": []}


def _reason_name(code):
    return _REASONS.get(code, "outro({})".format(code))


def _save():
    try:
        os.stat(CONFIG_DIR)
    except OSError:
        try:
            os.mkdir(CONFIG_DIR)
        except OSError:
            return
    try:
        with open(DIAG_FILE, "w") as f:
            ujson.dump(_state, f)
    except OSError:
        pass


def load_and_mark_boot():
    """Chamado no início do boot: lê o histórico anterior e registra este boot."""
    try:
        with open(DIAG_FILE, "r") as f:
            old = ujson.load(f)
        _state["boots"] = int(old.get("boots", 0))
        _state["mem"] = old.get("mem", [])[-MAX_MEM_SAMPLES:]
    except (OSError, ValueError):
        pass
    _state["boots"] += 1
    _state["boot_reason"] = _reason_name(machine.reset_cause())
    _save()
    return _state["boot_reason"]


def mem_sample(tag):
    """Anota a memória livre (bytes) com um rótulo, ex.: 'antes-envio'."""
    gc.collect()
    _state["mem"].append([tag, gc.mem_free()])
    if len(_state["mem"]) > MAX_MEM_SAMPLES:
        _state["mem"] = _state["mem"][-MAX_MEM_SAMPLES:]
    _save()


def snapshot():
    return dict(_state)
