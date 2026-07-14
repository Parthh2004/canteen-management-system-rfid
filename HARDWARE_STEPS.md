# Mega + ESP32 + RFID + OLED + GSM Integration Steps

This guide matches your exact hardware stack:
- Arduino Mega 2560 R3
- ESP32
- RC522 RFID
- OLED display (SSD1306)
- Buzzer
- Green LED + Red LED
- GSM module (SIM800L style)

## 1) Architecture

- Mega handles: RFID reading, OLED UI, LED/buzzer, optional GSM SMS
- ESP32 handles: Wi-Fi + HTTP API calls to your website backend
- Mega and ESP32 communicate by UART commands

## 2) Upload Files

- Upload `esp32_wifi_bridge.ino` to ESP32
- Upload `mega2560_rfid_oled_controller.ino` to Arduino Mega

## 3) Wiring Summary

### A) Mega <-> ESP32 UART

- Mega TX1 (pin 18) -> ESP32 RX2 (GPIO16) **through voltage divider**
- Mega RX1 (pin 19) <- ESP32 TX2 (GPIO17)
- GND (Mega) <-> GND (ESP32)

Important: Mega TX is 5V and ESP32 RX is 3.3V max. Use level shifting/divider.

### B) RC522 -> Mega

- SDA/SS -> D53
- SCK -> D52
- MOSI -> D51
- MISO -> D50
- RST -> D5
- 3.3V -> 3.3V
- GND -> GND

### C) OLED SSD1306 -> Mega

- SDA -> D20
- SCL -> D21
- VCC -> 5V or 3.3V (as per module spec)
- GND -> GND

### D) LEDs + Buzzer -> Mega

- Green LED anode -> D6 (via resistor)
- Red LED anode -> D7 (via resistor)
- Buzzer + -> D8
- LED cathodes / buzzer - -> GND

### E) GSM -> Mega Serial2

- Mega TX2 (D16) -> GSM RX
- Mega RX2 (D17) <- GSM TX
- Common GND
- Power GSM with stable external supply suitable for current spikes

## 4) Backend Prerequisites

1. Start backend in project folder:

```bash
npm start
```

2. Confirm API health:

- `http://10.164.195.91:4000/health`

## 5) ESP32 Settings

In `esp32_wifi_bridge.ino`, update:

- `WIFI_SSID`
- `WIFI_PASS`
- `BASE_URL` (currently `http://10.164.195.91:4000`)

If your laptop IP changes, run `ipconfig` and replace only the IP part in `BASE_URL`.

## 6) End-to-End Test

1. Open admin page in browser and login.
2. Add food to cart and click Finalize Order.
3. Mega OLED should show pending amount and ask for RFID scan.
4. Tap RFID card on RC522.
5. Payment result should appear:
   - Green LED + success beep for success
   - Red LED + fail beep for fail
6. Website dashboard updates transaction and balance.

## 7) Common Issues

### OLED garbage/noise
- Check SDA/SCL wiring
- Check OLED address (default in code is 0x3C)
- Ensure common GND

### ESP32 not receiving from Mega
- Check cross wiring TX<->RX
- Check baud rate both are 115200
- Ensure level shift on Mega TX -> ESP32 RX

### Payment timeout
- Pending order expires in 30 seconds by backend rule
- Re-create order and scan again quickly

### RFID not recognized
- Use real scanned UID from serial monitor
- Make sure same UID exists in student database

