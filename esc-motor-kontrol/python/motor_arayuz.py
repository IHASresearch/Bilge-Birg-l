import tkinter as tk
from tkinter import ttk, messagebox
import serial
import serial.tools.list_ports


class MotorArayuz:
    def __init__(self, root):
        self.root = root
        self.root.title("ESC Motor Kontrol Paneli")
        self.root.geometry("420x360")
        self.root.resizable(False, False)
        self.ser = None
        self.armed = False

        # 1. Bağlantı Bölümü
        frame_baglanti = tk.LabelFrame(root, text="1. Arduino Bağlantısı", padx=10, pady=8)
        frame_baglanti.pack(fill="x", padx=15, pady=8)

        self.port_combo = ttk.Combobox(frame_baglanti, values=self.portlari_bul(), width=18, state="readonly")
        if self.port_combo['values']:
            self.port_combo.current(0)
        self.port_combo.pack(side="left", padx=5)

        tk.Button(frame_baglanti, text="Yenile", command=self.port_yenile).pack(side="left", padx=3)
        self.btn_baglan = tk.Button(frame_baglanti, text="Bağlan", bg="#2196F3", fg="white", width=10, command=self.baglan)
        self.btn_baglan.pack(side="right", padx=5)

        # 2. ARM Bölümü
        frame_arm = tk.LabelFrame(root, text="2. Güvenli Başlatma (ARM)", padx=10, pady=8)
        frame_arm.pack(fill="x", padx=15, pady=8)

        self.btn_arm = tk.Button(
            frame_arm,
            text="MOTORU ARM ET (1500 µs)",
            bg="#FF9800",
            fg="white",
            font=("Arial", 10, "bold"),
            state="disabled",
            command=self.arm_et
        )
        self.btn_arm.pack(fill="x")

        # 3. Hızlanma / Yavaşlama Kontrolü
        frame_hiz = tk.LabelFrame(root, text="3. Hız Kontrolü (Yumuşak Geçişli)", padx=10, pady=10)
        frame_hiz.pack(fill="x", padx=15, pady=8)

        self.lbl_pwm = tk.Label(frame_hiz, text="Hedef: 1500 µs (%0)", font=("Arial", 12, "bold"))
        self.lbl_pwm.pack()

        self.slider = tk.Scale(
            frame_hiz,
            from_=1500,
            to=2000,
            orient="horizontal",
            length=350,
            state="disabled",
            command=self.slider_degisti
        )
        self.slider.set(1500)
        self.slider.pack(pady=5)

        btn_frame = tk.Frame(frame_hiz)
        btn_frame.pack(pady=5)

        self.btn_yavasla = tk.Button(btn_frame, text="◀ Yavaşla (-20)", width=15, state="disabled", command=lambda: self.hiz_adim(-20))
        self.btn_yavasla.pack(side="left", padx=10)

        self.btn_hizlan = tk.Button(btn_frame, text="Hızlan (+20) ▶", width=15, state="disabled", command=lambda: self.hiz_adim(20))
        self.btn_hizlan.pack(side="right", padx=10)

        # 4. Acil Durdurma
        self.btn_stop = tk.Button(
            root,
            text="ACİL DURDUR (1500 µs)",
            bg="#D32F2F",
            fg="white",
            font=("Arial", 11, "bold"),
            height=2,
            state="disabled",
            command=self.acil_durdur
        )
        self.btn_stop.pack(fill="x", padx=15, pady=10)

    def portlari_bul(self):
        return [port.device for port in serial.tools.list_ports.comports()]

    def port_yenile(self):
        self.port_combo['values'] = self.portlari_bul()
        if self.port_combo['values']:
            self.port_combo.current(0)

    def baglan(self):
        port = self.port_combo.get()
        if not port:
            messagebox.showwarning("Uyarı", "Lütfen bir COM portu seçin.")
            return
        try:
            self.ser = serial.Serial(port, 115200, timeout=1)
            self.btn_baglan.config(text="Bağlandı", bg="#4CAF50", state="disabled")
            self.btn_arm.config(state="normal")
        except Exception as e:
            messagebox.showerror("Bağlantı Hatası", str(e))

    def arm_et(self):
        if self.ser:
            self.ser.write(b"ARM\n")
            self.armed = True
            self.btn_arm.config(text="ARM EDİLDİ (HAZIR)", bg="#4CAF50")
            self.slider.config(state="normal")
            self.btn_hizlan.config(state="normal")
            self.btn_yavasla.config(state="normal")
            self.btn_stop.config(state="normal")

    def slider_degisti(self, val):
        if self.armed and self.ser:
            pwm = int(val)
            yuzde = int((pwm - 1500) / 5)
            self.lbl_pwm.config(text=f"Hedef: {pwm} µs (%{yuzde})")
            self.ser.write(f"SPD:{pwm}\n".encode())

    def hiz_adim(self, fark):
        yeni = max(1500, min(2000, self.slider.get() + fark))
        self.slider.set(yeni)

    def acil_durdur(self):
        if self.ser:
            self.ser.write(b"STOP\n")
            self.slider.set(1500)
            self.lbl_pwm.config(text="Hedef: 1500 µs (%0) - DURDURULDU")


if __name__ == "__main__":
    root = tk.Tk()
    app = MotorArayuz(root)
    root.mainloop()
