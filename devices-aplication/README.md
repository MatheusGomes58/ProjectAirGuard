# EcoBreath — Protótipo (Raspberry Pi Pico 2W)

Monitor de qualidade do ar: Pico 2W + ENS160/AHT21 (AQI, eCO₂, TVOC, temperatura,
umidade) + display redondo GC9A01 240×240 + bateria + botão HOME.

## Estrutura

```
devices-aplication/
├── firmware/          ← SÓ ISTO vai para a Pico (≈178 KB)
│   ├── main.py            ponto de entrada (Core 0 display, Core 1 rede/sensor)
│   ├── config.py          pinos, Wi-Fi, endereço da API
│   ├── display_core.py    telas, transição, botão HOME (IRQ)
│   ├── gc9a01.py          driver do display
│   ├── build.py           gera index.html do painel web na primeira execução
│   ├── logo.bin           logo 80×80 do splash
│   ├── secrets.example.py modelo da chave (copie para secrets.py; não vai p/ git)
│   ├── fonts/             s.bin m.bin l.bin xl.bin
│   ├── lib/               sensores, Wi-Fi, servidor web, envio p/ API
│   └── web/               painel web local (index.html, style.css, app.js)
├── pc/                ← fica no computador, NUNCA vai para a placa
│   ├── deploy.py          grava firmware/ na Pico e apaga o que sobrar lá
│   ├── limpar_pico.py     limpeza manual pelo Thonny (F5)
│   ├── teste_botao_pico.py diagnóstico do botão (roda na Pico, pelo Thonny)
│   ├── gen_fonts.py       gera firmware/fonts/*.bin
│   ├── sim/               simulador e testes no MicroPython do PC
│   ├── backup/            versões antigas
│   └── legado/            arquivos web antigos da raiz (não usados)
└── data/wifi.json     exemplo de Wi-Fi salvo (a Pico cria o dela em data/)
```

## Gravar na Pico

### Opção A — script (recomendado)
```bash
pip install mpremote               # uma vez
# feche o Thonny (ele segura a porta USB)
python3 pc/deploy.py --check       # mostra o que vai e o tamanho
python3 pc/deploy.py               # limpa a placa, copia firmware/ e reinicia
```
A limpeza apaga da Pico tudo que não está em `firmware/` (ex.: uma pasta
`tools/` enviada por engano), mas mantém `data/` (Wi-Fi salvo), `secrets.py`
e `index.html` (gerado na própria placa).

### Opção B — Thonny
1. Stop/Restart. Abra `pc/limpar_pico.py` e aperte F5 (limpa a placa).
2. No painel de arquivos do computador, entre na pasta **`firmware/`**.
3. Selecione **todo o conteúdo de `firmware/`** (não a pasta `devices-aplication`),
   botão direito → *Enviar para /*.
4. Reinicie a Pico.

## Testes no PC (sem placa)
Na pasta `firmware/`, com o MicroPython do PC:
```bash
micropython ../pc/sim/test_button.py    # botão HOME (IRQ, debounce, prioridade)
micropython ../pc/sim/test_loop.py      # loop principal
micropython ../pc/sim/run_sim.py        # gera as telas em ../pc/sim/out/
python3 ../pc/sim/to_png.py             # converte para PNG
```

## Pinos
| Função | GPIO |
|---|---|
| Display SCK / MOSI / CS / DC / RST | 18 / 19 / 17 / 20 / 21 |
| I²C SDA / SCL (ENS160 + AHT21) | 4 / 5 |
| Botão HOME (para GND, pull-up interno) | 1 |
| Bateria (ADC, divisor ÷2) | 26 |
