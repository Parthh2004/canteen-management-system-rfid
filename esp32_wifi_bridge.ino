#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// ==============================
// Update these values
// ==============================
const char* WIFI_SSID = "Yashraj";
const char* WIFI_PASS = "02122005";
const char* BASE_URL  = "http://10.16.194.91:4000";

// ESP32 <-> Mega serial link on UART0 (RX0/TX0)
// Mega TX1(18) -> ESP32 RX0, Mega RX1(19) <- ESP32 TX0

#define BRIDGE_SERIAL Serial

String serialBuffer;

String cleanField(String value) {
	value.replace("|", "/");
	value.replace("\n", " ");
	value.replace("\r", " ");
	return value;
}

bool ensureWiFi() {
	if (WiFi.status() == WL_CONNECTED) return true;

	WiFi.begin(WIFI_SSID, WIFI_PASS);
	unsigned long start = millis();
	while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
		delay(300);
	}

	if (WiFi.status() == WL_CONNECTED) return true;

	Serial.println("[ESP32] WiFi connection failed");
	return false;
}

String handlePendingRequest() {
	if (!ensureWiFi()) return "ERROR|WIFI_NOT_CONNECTED";

	HTTPClient http;
	String url = String(BASE_URL) + "/order/pending";
	http.begin(url);
	http.setTimeout(4000);
	int code = http.GET();
	String body = http.getString();
	http.end();

	if (code == 200) {
		DynamicJsonDocument doc(3072);
		DeserializationError err = deserializeJson(doc, body);
		if (err) return "ERROR|BAD_JSON_PENDING";

		int amount = doc["order"]["totalAmount"] | 0;
		String orderId = String((const char*)doc["order"]["_id"]);
		return "PENDING|1|" + String(amount) + "|" + cleanField(orderId);
	}

	if (code == 404) {
		return "PENDING|0";
	}

	return "ERROR|PENDING_HTTP_" + String(code);
}

String handleScanRequest(const String& uid) {
	if (!ensureWiFi()) return "RESULT|ERROR|WIFI_NOT_CONNECTED";

	HTTPClient http;
	String url = String(BASE_URL) + "/rfid/validate";
	http.begin(url);
	http.addHeader("Content-Type", "application/json");
	http.setTimeout(5000);

	String payload = String("{\"uid\":\"") + uid + "\"}";
	int code = http.POST(payload);
	String body = http.getString();
	http.end();

	DynamicJsonDocument doc(4096);
	deserializeJson(doc, body);

	if (code == 200) {
		String name = cleanField(String((const char*)(doc["student"]["name"] | "")));
		return "RESULT|CAPTURED|" + cleanField(uid) + "|" + name;
	}

	if (code == 400) {
		String status = cleanField(String((const char*)(doc["status"] | "")));
		String reason = cleanField(String((const char*)(doc["message"] | "PAYMENT_FAILED")));
		
		if (status == "invalid_card") {
			return "RESULT|FAIL|INVALID_CARD|0|0";
		}
		return "RESULT|FAIL|" + reason + "|0|0";
	}

	if (code == 404) {
		String reason = cleanField(String((const char*)(doc["message"] | "NOT_FOUND")));
		return "RESULT|ERROR|" + reason;
	}

	return "RESULT|ERROR|SCAN_HTTP_" + String(code);
}

void sendToMega(const String& line) {
	BRIDGE_SERIAL.println(line);
}

void processMegaCommand(String command) {
	command.trim();
	if (command.length() == 0) return;

	if (command == "PENDING?") {
		sendToMega(handlePendingRequest());
		return;
	}

	if (command.startsWith("SCAN|")) {
		String uid = command.substring(5);
		uid.trim();
		uid.toUpperCase();
		if (uid.length() == 0) {
			sendToMega("RESULT|ERROR|EMPTY_UID");
			return;
		}
		sendToMega(handleScanRequest(uid));
		return;
	}

	sendToMega("ERROR|UNKNOWN_COMMAND");
}

void readMegaSerial() {
	while (BRIDGE_SERIAL.available()) {
		char c = (char)BRIDGE_SERIAL.read();
		if (c == '\n') {
			processMegaCommand(serialBuffer);
			serialBuffer = "";
		} else if (c != '\r') {
			serialBuffer += c;
		}
	}
}

void setup() {
	BRIDGE_SERIAL.begin(115200);
	ensureWiFi();
}

void loop() {
	readMegaSerial();

	// Auto-reconnect WiFi if dropped.
	if (WiFi.status() != WL_CONNECTED) {
		ensureWiFi();
	}

	delay(10);
}
