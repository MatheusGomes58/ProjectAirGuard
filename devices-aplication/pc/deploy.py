#!/usr/bin/env python3
# ==============================================================================
# deploy.py — grava na Pico 2W exatamente o conteúdo de firmware/ (roda no PC).
#
#   python3 pc/deploy.py            grava (feche o Thonny antes: ele segura a porta)
#   python3 pc/deploy.py --check    só mostra o que vai para a placa e o tamanho
#
# O que faz:
#   1. lista os arquivos de firmware/ (ignora __pycache__, *.pyc e secrets.example.py);
#   2. apaga da Pico tudo que não estiver nessa lista (ex.: a pasta tools/),
#      PRESERVANDO data/ (Wi-Fi salvo), secrets.py e index.html (gerado na placa);
#   3. copia os arquivos e reinicia a Pico.
# Precisa do mpremote:  pip install mpremote
# ==============================================================================
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def mpremote_bin():
    """Encontra mpremote no PATH ou no ambiente virtual local do projeto."""
    candidates = [
        os.environ.get("MPREMOTE"),
        os.path.join(os.path.dirname(HERE), ".venv-mpremote", "bin", "mpremote"),
        os.path.join(os.path.dirname(HERE), ".venv", "bin", "mpremote"),
        shutil.which("mpremote"),
    ]
    for path in candidates:
        if path and os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    sys.exit("mpremote não encontrado. Instale com: python3 -m pip install --user mpremote")


MPREMOTE = mpremote_bin()

FW = os.path.normpath(os.path.join(HERE, "..", "firmware"))
SKIP_NAMES = {"__pycache__", "secrets.example.py"}
SKIP_EXT = (".pyc",)
# Ficam na placa mesmo não estando em firmware/:
KEEP_ON_DEVICE = {"data", "secrets.py", "index.html"}
FLASH_KB = 2048 - 1024   # Pico 2W: 4 MB de flash, ~1 MB livre para arquivos é o pior caso


def firmware_files():
    out = []
    for root, dirs, files in os.walk(FW):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_NAMES)
        for f in sorted(files):
            if f in SKIP_NAMES or f.endswith(SKIP_EXT):
                continue
            full = os.path.join(root, f)
            out.append((os.path.relpath(full, FW).replace(os.sep, "/"), os.path.getsize(full)))
    return out


def report(files):
    total = sum(s for _, s in files)
    print("Arquivos que vão para a Pico ({}):".format(len(files)))
    for path, size in files:
        print("  {:7.1f} KB  {}".format(size / 1024, path))
    print("  ----------")
    print("  {:7.1f} KB  total".format(total / 1024))
    return total


def mpremote(*args, capture=False):
    port = os.environ.get("PICO_PORT", "")
    connection = ["connect", port] if port else ["connect", "auto"]
    cmd = [MPREMOTE] + connection + list(args)
    if capture:
        return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    subprocess.run(cmd, check=True)


# Código que roda NA PICO: apaga o que não está na lista e mostra o espaço.
CLEAN = r'''
import os
keep = set(%r)
keep_top = set(%r)
def isdir(p):
    try: return os.stat(p)[0] & 0x4000
    except OSError: return 0
def walk(d):
    for n in os.listdir(d):
        p = (d.rstrip("/") + "/" + n)
        if isdir(p):
            yield from walk(p)
            yield p + "/"
        else:
            yield p
def free():
    s = os.statvfs("/"); return s[0] * s[3] // 1024, s[0] * s[2] // 1024
print("ANTES livre=%%d KB de %%d KB" %% free())
for p in list(walk("/")):
    rel = p[1:]
    top = rel.split("/")[0]
    if top in keep_top:
        continue
    if rel.endswith("/"):
        d = rel[:-1]
        if not any(k.startswith(d + "/") for k in keep):
            try: os.rmdir(p[:-1]); print("apagado", p)
            except OSError: pass
    elif rel not in keep:
        try:
            os.remove(p)
            print("apagado", p)
        except OSError:
            pass
print("DEPOIS livre=%%d KB de %%d KB" %% free())
'''


def main():
    files = firmware_files()
    total = report(files)
    if "--check" in sys.argv:
        return
    try:
        subprocess.run([MPREMOTE, "--version"], check=True, capture_output=True)
    except (OSError, subprocess.CalledProcessError) as e:
        sys.exit("mpremote indisponível: {}".format(e))

    names = [p for p, _ in files]
    print("\n1/4 Limpando a Pico (mantém data/, secrets.py e index.html)...")
    script = CLEAN % (names, sorted(KEEP_ON_DEVICE))
    tmp = os.path.join(HERE, ".clean_tmp.py")
    with open(tmp, "w") as f:
        f.write(script)
    try:
        mpremote("run", tmp)
    finally:
        os.remove(tmp)

    print("\n2/4 Criando pastas...")
    dirs = sorted({os.path.dirname(p) for p in names if "/" in p})
    for d in dirs:
        port = os.environ.get("PICO_PORT", "")
        connection = ["connect", port] if port else ["connect", "auto"]
        result = subprocess.run([MPREMOTE] + connection + ["mkdir", ":" + d], capture_output=True, text=True)
        if result.returncode != 0 and "File exists" not in result.stderr:
            raise subprocess.CalledProcessError(result.returncode, result.args, result.stdout, result.stderr)

    print("\n3/4 Copiando {:.1f} KB...".format(total / 1024))
    for p in names:
        mpremote("cp", os.path.join(FW, p), ":" + p)
        print("  ok", p)
    secrets = os.path.join(FW, "secrets.py")
    if not os.path.exists(secrets):
        print("  (sem firmware/secrets.py: o envio para a nuvem vai mostrar FALHA)")

    print("\n4/4 Reiniciando a Pico...")
    mpremote("reset")
    print("Pronto.")


if __name__ == "__main__":
    main()
