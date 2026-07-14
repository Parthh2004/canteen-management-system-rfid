#include <WiFi.h>
#include <HTTPClient.h>
#include <SPI.h>
#include <MFRC522.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <ArduinoJson.h>

// ===========================
// Wi-Fi + Backend Config
// ===========================
const char* WIFI_SSID = "YOUR_WIFI_NAME";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

// Use your current laptop IP here.
const char* BASE_URL = "http://10.164.195.91:4000";

// ===========================
// RC522 Pins (ESP32)
// ===========================
#define RFID_SS   5
#define RFID_RST  27

// ===========================
// OLED (I2C) Pins (ESP32)
// ===========================
#define OLED_SDA  21
#define OLED_SCL  22
#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_ADDR 0x3C

// Optional buzzer pin
#define BUZZER_PIN 4

MFRC522 rfid(RFID_SS, RFID_RST);
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

bool hasPendingOrder = false;
String pendingOrderId = "";
int pendingAmount = 0;
unsigned long lastPollMs = 0;
const unsigned long POLL_INTERVAL_MS = 1500;

void beep(unsigned int ms = 120) {
  digitalWrite(BUZZER_PIN, HIGH);
  delay(ms);
  digitalWrite(BUZZER_PIN, LOW);
}

void showText(const String& line1, const String& line2 = "", const String& line3 = "", const String& line4 = "") {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.println(line1);
  display.println(line2);
  display.println(line3);
  display.println(line4);
  display.display();
}

String uidToHex(MFRC522::Uid* uid) {
  String out = "";
  for (byte i = 0; i < uid->size; i++) {
    if (uid->uidByte[i] < 0x10) out += "0";
    out += String(uid->uidByte[i], HEX);
  }
  out.toUpperCase();
  return out;
}

bool ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) return true;

  showText("WiFi connecting...", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    delay(300);
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("WiFi connected. IP: ");
    Serial.println(WiFi.localIP());
    showText("WiFi connected", WiFi.localIP().toString());
    return true;
  }

  Serial.println("WiFi connection failed");
  showText("WiFi failed", "Check SSID/PASS");
  return false;
}

void fetchPendingOrder() {
  if (!ensureWiFi()) return;

  HTTPClient http;
  String url = String(BASE_URL) + "/order/pending";
  http.begin(url);
  http.setTimeout(3000);

  int code = http.GET();
  String body = http.getString();
  http.end();

  if (code == 200) {
    DynamicJsonDocument doc(2048);
    DeserializationError err = deserializeJson(doc, body);
    if (err) {
      Serial.println("JSON parse error in /order/pending");
      return;
    }

    hasPendingOrder = true;
    pendingOrderId = String((const char*)doc["order"]["_id"]);
    pendingAmount = doc["order"]["totalAmount"] | 0;

    String l1 = "Pending Order";
    String l2 = "Amount: Rs " + String(pendingAmount);
    String l3 = "Scan RFID card";
    String l4 = pendingOrderId.substring(0, 8);
    showText(l1, l2, l3, l4);

    Serial.println("Pending order active");
    return;
  }

  if (code == 404) {
    hasPendingOrder = false;
    pendingOrderId = "";
    pendingAmount = 0;
    showText("Waiting order", "Create from admin");
    return;
  }

  Serial.print("/order/pending failed: ");
  Serial.println(code);
  showText("API error", "/order/pending", "Code: " + String(code));
}

void submitRFID(const String& uid) {
  if (!ensureWiFi()) return;

  HTTPClient http;
  String url = String(BASE_URL) + "/rfid/scan";
  http.begin(url);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(5000);

  String payload = String("{\"uid\":\"") + uid + "\"}";
  int code = http.POST(payload);
  String body = http.getString();
  http.end();

  Serial.print("UID submitted: ");
  Serial.println(uid);
  Serial.print("Response code: ");
  Serial.println(code);
  Serial.println(body);

  DynamicJsonDocument doc(4096);
  deserializeJson(doc, body);

  if (code == 200) {
    int deducted = doc["deducted"] | 0;
    int remaining = doc["remainingBalance"] | 0;
    const char* name = doc["student"]["name"] | "Student";

    hasPendingOrder = false;
    pendingOrderId = "";
    pendingAmount = 0;

    beep(130);
    delay(80);
    beep(130);

    showText("Payment Success", String(name), "Deducted: Rs " + String(deducted), "Bal: Rs " + String(remaining));
    delay(1500);
    return;
  }

  if (code == 400) {
    const char* msg = doc["message"] | "Insufficient";
    int required = doc["requiredAmount"] | 0;
    int available = doc["availableBalance"] | 0;

    beep(300);
    showText("Payment Failed", String(msg), "Req: Rs " + String(required), "Bal: Rs " + String(available));
    delay(1500);
    return;
  }

  if (code == 404) {
    const char* msg = doc["message"] | "No pending order";
    showText("RFID Error", String(msg));
    delay(1200);
    return;
  }

  showText("RFID API Error", "Code: " + String(code));
  delay(1200);
}

void checkRFID() {
  if (!hasPendingOrder) return;

  if (!rfid.PICC_IsNewCardPresent()) return;
  if (!rfid.PICC_ReadCardSerial()) return;

  String uid = uidToHex(&rfid.uid);
  showText("Card detected", uid, "Submitting...");
  submitRFID(uid);

  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();
}

void setup() {
  Serial.begin(115200);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  Wire.begin(OLED_SDA, OLED_SCL);
  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("OLED init failed");
    while (true) delay(100);
  }

  showText("Booting...", "Canteen RFID");

  SPI.begin(18, 19, 23, RFID_SS);
  rfid.PCD_Init();

  ensureWiFi();
  fetchPendingOrder();
}

void loop() {
  if (millis() - lastPollMs >= POLL_INTERVAL_MS) {
    lastPollMs = millis();
    fetchPendingOrder();
  }

  checkRFID();
  delay(20);
}
