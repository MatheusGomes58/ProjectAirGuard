import sys
sys.path.insert(0, "../pc/sim"); sys.path.insert(1, ".")
import machine, display_core as dc
dc.init_display(); dc.draw_splash()
raw = open("logo.bin", "rb").read()
fb = machine.FB
x0, y0 = 80, 52
same = all(fb[((y0 + y) * 240 + x0) * 2:((y0 + y) * 240 + x0) * 2 + 160] == raw[y * 160:(y + 1) * 160] for y in range(80))
print("logo idêntico ao arquivo:", same)
