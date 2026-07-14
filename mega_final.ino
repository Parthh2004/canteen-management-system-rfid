#include <SPI.h>
#include <MFRC522.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

/*
	Project: Canteen Management System (Mega Final)
	Board: Arduino Mega 2560

	Actual pin mapping used:
	- OLED (I2C): SCL=21, SDA=20
	- ESP32 bridge (UART1): TX1(18) -> ESP32 RX0, RX1(19) <- ESP32 TX0
	- GSM SIM800C (UART2): TX2(16) -> RXD, RX2(17) <- TXD, RST=7
	- RFID RC522 (SPI): SS=53, SCK=52, MOSI=51, MISO=50, RST=5
	- Output devices: Green LED=4, Red LED=3, Buzzer=24
*/

// ==============================
// RC522 (Arduino Mega SPI)
// ==============================
#define RFID_SS_PIN   53
#define RFID_RST_PIN  5

// ==============================
// OLED
// ==============================
#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_ADDR 0x3C

// ==============================
// Indicators
// ==============================
#define GREEN_LED_PIN 4
#define RED_LED_PIN   3
#define BUZZER_PIN    24

// ==============================
// GSM (SIM800C) on Serial2
// Mega RX2=17, TX2=16
// ==============================
#define GSM_ENABLED true
#define GSM_RST_PIN 7

MFRC522 rfid(RFID_SS_PIN, RFID_RST_PIN);
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

bool pendingOrder = false;
int pendingAmount = 0;
String pendingOrderId = "";

unsigned long lastPendingPoll = 0;
const unsigned long PENDING_POLL_MS = 1500;

String bridgeRxBuffer;

void setLights(bool greenOn, bool redOn) {
	digitalWrite(GREEN_LED_PIN, greenOn ? HIGH : LOW);
	digitalWrite(RED_LED_PIN, redOn ? HIGH : LOW);
}

void beep(unsigned int ms) {
	digitalWrite(BUZZER_PIN, HIGH);
	delay(ms);
	digitalWrite(BUZZER_PIN, LOW);
}

void beepSuccess() {
	beep(100);
	delay(70);
	beep(100);
}

void beepFail() {
	beep(320);
}

void showText(const String& l1, const String& l2 = "", const String& l3 = "", const String& l4 = "") {
	display.clearDisplay();
	display.setTextSize(1);
	display.setTextColor(SSD1306_WHITE);
	display.setCursor(0, 0);
	display.println(l1);
	display.println(l2);
	display.println(l3);
	display.println(l4);
	display.display();
}

String tokenAt(const String& line, int index) {
	int start = 0;
	int found = 0;

	for (int i = 0; i <= line.length(); i++) {
		if (i == line.length() || line.charAt(i) == '|') {
			if (found == index) {
				return line.substring(start, i);
			}
			found++;
			start = i + 1;
		}
	}

	return "";
}

String uidToHex(MFRC522::Uid* uid) {
	String result = "";
	for (byte i = 0; i < uid->size; i++) {
		if (uid->uidByte[i] < 0x10) result += "0";
		result += String(uid->uidByte[i], HEX);
	}
	result.toUpperCase();
	return result;
}

void sendBridgeCommand(const String& cmd) {
	Serial1.println(cmd);
	Serial.print("[MEGA->ESP32] ");
	Serial.println(cmd);
}

void sendGsmCommand(const String& cmd, unsigned long waitMs = 600) {
	Serial2.println(cmd);
	delay(waitMs);
	while (Serial2.available()) {
		Serial.write(Serial2.read());
	}
}

void initGsmResetPin() {
	pinMode(GSM_RST_PIN, OUTPUT);
	digitalWrite(GSM_RST_PIN, HIGH);
}

void pulseGsmReset() {
	digitalWrite(GSM_RST_PIN, LOW);
	delay(250);
	digitalWrite(GSM_RST_PIN, HIGH);
	delay(3000);
}

void sendSms(String phone, int deducted, int remaining) {
	if (!GSM_ENABLED) return;
	if (phone.length() < 8) return;

	String message = "Canteen Payment Successful\n";
	message += "Deducted: Rs " + String(deducted) + "\n";
	message += "Remaining Balance: Rs " + String(remaining);

	sendGsmCommand("AT", 700);
	sendGsmCommand("AT+CMGF=1", 700);

	Serial2.print("AT+CMGS=\"");
	Serial2.print(phone);
	Serial2.println("\"");
	delay(1200);

	Serial2.print(message);
	delay(500);
	Serial2.write(26);
	delay(3000);

	while (Serial2.available()) {
		Serial.write(Serial2.read());
	}
}

void processBridgeLine(String line) {
	line.trim();
	if (line.length() == 0) return;

	Serial.print("[ESP32->MEGA] ");
	Serial.println(line);

	String t0 = tokenAt(line, 0);

	if (t0 == "PENDING") {
		String has = tokenAt(line, 1);
		if (has == "1") {
			pendingOrder = true;
			pendingAmount = tokenAt(line, 2).toInt();
			pendingOrderId = tokenAt(line, 3);
			setLights(false, false);
			showText("Pending Order", "Amount: Rs " + String(pendingAmount), "Scan RFID card", pendingOrderId.substring(0, 8));
		} else {
			pendingOrder = false;
			pendingAmount = 0;
			pendingOrderId = "";
			setLights(false, false);
			showText("Waiting order", "Create from admin");
		}
		return;
	}

	if (t0 == "RESULT") {
		String t1 = tokenAt(line, 1);

		if (t1 == "SUCCESS") {
			int deducted = tokenAt(line, 2).toInt();
			int remaining = tokenAt(line, 3).toInt();
			String name = tokenAt(line, 4);
			String phone = tokenAt(line, 5);

			pendingOrder = false;
			pendingAmount = 0;
			pendingOrderId = "";

			setLights(true, false);
			beepSuccess();
			showText("Payment Success", name, "Deducted: Rs " + String(deducted), "Bal: Rs " + String(remaining));

			sendSms(phone, deducted, remaining);

			delay(1500);
			setLights(false, false);
			return;
		}

		if (t1 == "FAIL") {
			String reason = tokenAt(line, 2);
			int required = tokenAt(line, 3).toInt();
			int available = tokenAt(line, 4).toInt();

			setLights(false, true);
			beepFail();
			showText("Payment Failed", reason, "Req: Rs " + String(required), "Bal: Rs " + String(available));
			delay(1700);
			setLights(false, false);
			return;
		}

		if (t1 == "ERROR") {
			String reason = tokenAt(line, 2);
			setLights(false, true);
			beepFail();
			showText("RFID Error", reason);
			delay(1400);
			setLights(false, false);
			return;
		}
	}

	if (t0 == "ERROR") {
		String reason = tokenAt(line, 1);
		setLights(false, true);
		showText("Bridge Error", reason);
		delay(1200);
		setLights(false, false);
	}
}

void readBridgeSerial() {
	while (Serial1.available()) {
		char c = (char)Serial1.read();
		if (c == '\n') {
			processBridgeLine(bridgeRxBuffer);
			bridgeRxBuffer = "";
		} else if (c != '\r') {
			bridgeRxBuffer += c;
		}
	}
}

void checkRFIDAndSend() {
	if (!pendingOrder) return;
	if (!rfid.PICC_IsNewCardPresent()) return;
	if (!rfid.PICC_ReadCardSerial()) return;

	String uid = uidToHex(&rfid.uid);
	showText("Card detected", uid, "Processing...");
	sendBridgeCommand("SCAN|" + uid);

	rfid.PICC_HaltA();
	rfid.PCD_StopCrypto1();
}

void setup() {
	pinMode(GREEN_LED_PIN, OUTPUT);
	pinMode(RED_LED_PIN, OUTPUT);
	pinMode(BUZZER_PIN, OUTPUT);
	setLights(false, false);
	digitalWrite(BUZZER_PIN, LOW);

	Serial.begin(115200);
	Serial1.begin(115200);
	Serial2.begin(9600);

	initGsmResetPin();
	if (GSM_ENABLED) {
		pulseGsmReset();
	}

	Wire.begin();
	if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
		Serial.println("OLED init failed");
		while (true) {
			delay(100);
		}
	}

	SPI.begin();
	rfid.PCD_Init();

	showText("Mega RFID Ready", "Waiting bridge...");
	delay(600);
	sendBridgeCommand("PENDING?");
}

void loop() {
	readBridgeSerial();

	if (millis() - lastPendingPoll >= PENDING_POLL_MS) {
		lastPendingPoll = millis();
		sendBridgeCommand("PENDING?");
	}

	checkRFIDAndSend();
	delay(10);
}
