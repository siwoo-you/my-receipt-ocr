"use client";

import { useEffect, useRef, useState } from "react";
import Tesseract, { createWorker } from "tesseract.js";

export default function ReceiptOCR() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [text, setText] = useState("");
  const [toast, setToast] = useState("");
  const [progress, setProgress] = useState(0);
  const [keywords, setKeywords] = useState("적립,포인트,5포인트,리워드,적립완료");
  const [running, setRunning] = useState(false);
  const scanTimer = useRef<NodeJS.Timeout | null>(null);
  const workerRef = useRef<any>(null);
  const [points, setPoints] = useState<number>(() => Number(localStorage.getItem("points") || 0));

  // ── 카메라 시작/정지 ──────────────────────────────────────────
  const startCamera = async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (videoRef.current) videoRef.current.srcObject = stream;
  };
  const stopCamera = () => {
    const s = videoRef.current?.srcObject as MediaStream | null;
    s?.getTracks().forEach((t) => t.stop());
  };

  // ── Tesseract 워커 준비(1회) ─────────────────────────────────
  const ensureWorker = async () => {
    if (workerRef.current) return workerRef.current;
    const w = await createWorker("kor+eng", 1, {
      langPath: "https://tessdata.projectnaptha.com/4.0.0_best",
      logger: (m) => {
        if (m.status === "recognizing text" && m.progress != null) setProgress(Math.round(m.progress * 100));
      },
    });
    workerRef.current = w;
    return w;
  };

  // ── 전처리: 그레이스케일 + 약한 대비/밝기 보정 ────────────────
  const preprocess = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const contrast = 1.15, brightness = 10;
    for (let i = 0; i < d.length; i += 4) {
      const gray = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      let v = gray * contrast + brightness;
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
  };

  // ── 1회 스캔 ────────────────────────────────────────────────
  const scanOnce = async () => {
    const video = videoRef.current, canvas = canvasRef.current;
    if (!video || !canvas) return;

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    // 비디오 프레임을 캔버스 중앙에 맞춰 그림
    const vw = video.videoWidth, vh = video.videoHeight;
    const cw = canvas.width, ch = canvas.height;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cw, ch);
    const scale = Math.min(cw / vw, ch / vh);
    const dw = Math.round(vw * scale), dh = Math.round(vh * scale);
    const ox = Math.floor((cw - dw) / 2), oy = Math.floor((ch - dh) / 2);
    ctx.drawImage(video, ox, oy, dw, dh);

    // 전처리
    preprocess(ctx, cw, ch);

    setProgress(0);
    setText("인식 중...");

    const worker = await ensureWorker();
    const { data } = await worker.recognize(canvas);
    const recognized = data.text || "";
    setText(recognized);

    const hit = hitKeyword(recognized, keywords);
    const five = detectFivePoints(recognized);

    if (hit && five) {
      accruePoint(5);
      showToast("🎉 5포인트가 적립되었습니다!");
      // 중복 적립 방지 쿨다운(3초)
      pauseAuto(3000);
    } else if (hit) {
      showToast("문구 감지됨(포인트 숫자 불명)");
    }
  };

  // ── 키워드/포인트 규칙 ───────────────────────────────────────
  const hitKeyword = (text: string, raw: string) => {
    const lower = text.toLowerCase();
    return raw.split(",").map(s => s.trim().toLowerCase()).filter(Boolean).some(k => lower.includes(k));
  };
  // "5포인트/5 point(s)/5점" 등 감지
  const detectFivePoints = (text: string) => {
    const t = text.replace(/\s+/g, "");
    return /(5\s*(포인트|point|points|점))|((포인트|point|points)\s*5)/i.test(t);
  };

  // ── 포인트 적립(로컬 저장 + 서버에 이벤트 전송 데모) ────────
  const accruePoint = async (p: number) => {
    const val = points + p;
    setPoints(val);
    localStorage.setItem("points", String(val));
    // 서버에 기록(데모 API). 실패해도 UI는 진행.
    fetch("/api/points", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delta: p, reason: "ocr_hit", at: Date.now() }) }).catch(()=>{});
  };

  // ── 자동 스캔 on/off ────────────────────────────────────────
  const startAuto = () => {
    if (scanTimer.current) return;
    setRunning(true);
    scanTimer.current = setInterval(() => { scanOnce().catch(()=>{}); }, 1500);
  };
  const stopAuto = () => {
    setRunning(false);
    if (scanTimer.current) { clearInterval(scanTimer.current); scanTimer.current = null; }
  };
  const pauseAuto = (ms: number) => {
    if (!scanTimer.current) return;
    stopAuto();
    setTimeout(() => runningRef.current && startAuto(), ms);
  };
  const runningRef = useRef(false);
  useEffect(() => { runningRef.current = running; }, [running]);

  // ── mount/unmount ──────────────────────────────────────────
  useEffect(() => {
    startCamera().catch(e => alert("카메라 오류: " + e.message));
    return () => { stopAuto(); stopCamera(); };
  }, []);

  // ── UI ─────────────────────────────────────────────────────
  return (
    <div style={{ padding: 20, fontFamily: "system-ui, sans-serif", maxWidth: 720, margin: "0 auto" }}>
      <h1>📷 영수증 OCR 인식 (자동 스캔)</h1>

      <div style={{display:"grid",gridTemplateColumns:"1fr",gap:12}}>
        <video ref={videoRef} autoPlay playsInline style={{ width: "100%", borderRadius: 12, border:"1px solid #e5e5e5" }} />
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          <button onClick={scanOnce}>1회 스캔</button>
          {!running ? <button onClick={startAuto}>자동 스캔 시작</button> : <button onClick={stopAuto}>자동 스캔 정지</button>}
          <span style={{marginLeft:"auto"}}>보유 포인트: <b>{points}</b> P</span>
        </div>
        <input
          value={keywords}
          onChange={(e) => setKeywords(e.target.value)}
          placeholder="찾을 키워드(쉼표로 구분)"
          style={{ padding: 10, borderRadius: 10, border: "1px solid #ddd" }}
        />
      </div>

      {/* 보이는 캔버스는 숨김 */}
      <canvas ref={canvasRef} width={800} height={1000} style={{ display: "none" }} />

      <div style={{ marginTop: 12, height: 6, background: "#eee", borderRadius: 999 }}>
        <div style={{ width: `${progress}%`, height: "100%", background: "#111", transition: "width .2s", borderRadius: 999 }} />
      </div>

      <pre style={{ background: "#f8f8f8", padding: 12, whiteSpace: "pre-wrap", marginTop: 12, borderRadius: 12, border:"1px solid #eee" }}>
        {text}
      </pre>

      {toast && (
        <div style={{ position: "fixed", top: 20, left: "50%", transform: "translateX(-50%)",
          background: "#111", color: "#fff", padding: "10px 16px", borderRadius: 12 }}>
          {toast}
        </div>
      )}
    </div>
  );
}
