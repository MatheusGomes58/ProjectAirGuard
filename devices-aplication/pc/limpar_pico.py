# ==============================================================================
# limpar_pico.py — roda NA PICO (Thonny: abra este arquivo e aperte F5).
#
# Apaga da Pico tudo que não faz parte do firmware (ex.: a pasta tools/ com
# imagens do simulador, que encheu a memória flash) e mostra o espaço livre.
# NÃO apaga: o firmware, as fontes, a pasta data/ (Wi-Fi salvo) e secrets.py.
# ==============================================================================
import os

KEEP_FILES = {
    "main.py", "config.py", "display_core.py", "gc9a01.py", "build.py",
    "logo.bin", "secrets.py", "index.html",
}
KEEP_DIRS = {"lib", "fonts", "web", "data"}


def is_dir(path):
    try:
        return os.stat(path)[0] & 0x4000 != 0
    except OSError:
        return False


def remove_tree(path):
    if is_dir(path):
        for name in os.listdir(path):
            remove_tree(path + "/" + name)
        os.rmdir(path)
    else:
        os.remove(path)
    print("  apagado:", path)


def free_kb():
    s = os.statvfs("/")
    return s[0] * s[3] // 1024


print("Espaço livre antes: {} KB".format(free_kb()))
for name in os.listdir("/"):
    path = "/" + name
    if name in KEEP_FILES or name in KEEP_DIRS:
        continue
    remove_tree(path)
print("Espaço livre depois: {} KB".format(free_kb()))
print("Arquivos que ficaram:", sorted(os.listdir("/")))
