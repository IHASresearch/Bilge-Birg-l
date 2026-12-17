#include <Servo.h>

Servo esc;
const int escPin = 9; // Beyaz sinyal kablosu -> D9, Siyah kablo -> GND

int mevcutPWM = 1500;
int hedefPWM = 1500;
bool armEdildi = false;

unsigned long sonAdimZamani = 0;
const int rampaHiziMs = 15; // İvmelenme gecikmesi (ms)

void setup() {
  Serial.begin(115200);
  esc.attach(escPin);
  esc.writeMicroseconds(1500); // Bidirectional ESC için güvenli nötr/ARM sinyali
}

void loop() {
  if (Serial.available() > 0) {
    String komut = Serial.readStringUntil('\n');
    komut.trim();

    if (komut == "ARM") {
      esc.writeMicroseconds(1500);
      mevcutPWM = 1500;
      hedefPWM = 1500;
      armEdildi = true;
      Serial.println("DURUM:ARM_OK");
    }
    else if (komut == "STOP") {
      hedefPWM = 1500;
      mevcutPWM = 1500;
      esc.writeMicroseconds(1500);
      Serial.println("DURUM:STOPPED");
    }
    else if (komut.startsWith("SPD:") && armEdildi) {
      int yeniHedef = komut.substring(4).toInt();
      hedefPWM = constrain(yeniHedef, 1500, 2000);
    }
  }

  // Yumuşak hızlanma ve yavaşlama (Ramping)
  if (armEdildi && millis() - sonAdimZamani >= rampaHiziMs) {
    sonAdimZamani = millis();
    if (mevcutPWM < hedefPWM) {
      mevcutPWM += 2;
      if (mevcutPWM > hedefPWM) mevcutPWM = hedefPWM;
      esc.writeMicroseconds(mevcutPWM);
      Serial.print("PWM:");
      Serial.println(mevcutPWM);
    }
    else if (mevcutPWM > hedefPWM) {
      mevcutPWM -= 2;
      if (mevcutPWM < hedefPWM) mevcutPWM = hedefPWM;
      esc.writeMicroseconds(mevcutPWM);
      Serial.print("PWM:");
      Serial.println(mevcutPWM);
    }
  }
}
