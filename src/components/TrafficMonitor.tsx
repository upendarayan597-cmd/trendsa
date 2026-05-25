/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import * as tf from '@tensorflow/tfjs';
import * as cocoSsd from '@tensorflow-models/coco-ssd';
import { audioService } from '@/src/lib/audio';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Slider } from '@/components/ui/slider';
import { AlertTriangle, Camera, Shield, Settings2, Volume2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

interface Detection {
  bbox: [number, number, number, number];
  class: string;
  score: number;
}

export default function TrafficMonitor() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [model, setModel] = useState<cocoSsd.ObjectDetection | null>(null);
  const [isModelLoading, setIsModelLoading] = useState(true);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [sensitivity, setSensitivity] = useState(0.4); // 0 to 1
  const [isWarning, setIsWarning] = useState(false);
  const [lastBeepTime, setLastBeepTime] = useState(0);
  const [fps, setFps] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Load model
  useEffect(() => {
    async function loadModel() {
      try {
        await tf.ready();
        const loadedModel = await cocoSsd.load();
        setModel(loadedModel);
        setIsModelLoading(false);
      } catch (error) {
        console.error("Failed to load COCO-SSD model:", error);
      }
    }
    loadModel();
  }, []);

  // Start camera
  const startCamera = async () => {
    setCameraError(null);
    // Initialize audio on user gesture
    audioService.beep(440, 10, 0); 

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError("Your browser does not support camera access.");
      return;
    }

    // Diagnostic: Log available devices
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      console.log("Available media devices:", devices.map(d => ({ kind: d.kind, label: d.label })));
    } catch (dErr) {
      console.warn("Could not enumerate devices:", dErr);
    }

    try {
      // First try: Environment (Back) Camera
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { 
          facingMode: 'environment',
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: false,
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        setIsCameraActive(true);
      }
    } catch (err) {
      console.warn("Environment camera not found, trying fallback:", err);
      try {
        // Fallback: Any available camera
        const fallbackStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
        if (videoRef.current) {
          videoRef.current.srcObject = fallbackStream;
          setIsCameraActive(true);
        }
      } catch (fallbackErr) {
        console.error("Error accessing any camera:", fallbackErr);
        if (fallbackErr instanceof Error) {
          if (fallbackErr.name === 'NotFoundError' || fallbackErr.name === 'DevicesNotFoundError') {
            setCameraError("No camera device found. Please ensure a camera is connected.");
          } else if (fallbackErr.name === 'NotAllowedError' || fallbackErr.name === 'PermissionDeniedError') {
            setCameraError("Camera permission denied. Please allow camera access in your browser settings.");
          } else {
            setCameraError(`Camera error: ${fallbackErr.message}`);
          }
        } else {
          setCameraError("An unknown error occurred while accessing the camera.");
        }
      }
    }
  };

  // Detection Loop
  useEffect(() => {
    let animationId: number;
    let lastTime = performance.now();

    const detect = async () => {
      if (model && videoRef.current && videoRef.current.readyState === 4) {
        const predictions = await model.detect(videoRef.current);
        
        // Update FPS
        const now = performance.now();
        setFps(Math.round(1000 / (now - lastTime)));
        lastTime = now;

        drawDetections(predictions);
        checkProximity(predictions);
      }
      animationId = requestAnimationFrame(detect);
    };

    if (isCameraActive && model) {
      detect();
    }

    return () => cancelAnimationFrame(animationId);
  }, [isCameraActive, model, sensitivity]);

  const drawDetections = (predictions: Detection[]) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx || !videoRef.current || !canvasRef.current) return;

    // Match canvas size to video
    canvasRef.current.width = videoRef.current.videoWidth;
    canvasRef.current.height = videoRef.current.videoHeight;

    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    predictions.forEach(prediction => {
      const [x, y, width, height] = prediction.bbox;
      const isVehicle = ['car', 'truck', 'bus', 'motorcycle'].includes(prediction.class);
      
      if (isVehicle) {
        const areaRatio = (width * height) / (ctx.canvas.width * ctx.canvas.height);
        const threshold = (1.1 - sensitivity) * 0.2;
        const isClose = areaRatio > threshold;

        // Draw bounding box
        ctx.strokeStyle = isClose ? '#ff3b30' : '#34c759';
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.strokeRect(x, y, width, height);

        // Draw label background
        ctx.fillStyle = isClose ? 'rgba(255, 59, 48, 0.8)' : 'rgba(52, 199, 89, 0.8)';
        const label = `${prediction.class.toUpperCase()} ${Math.round(prediction.score * 100)}%`;
        const labelWidth = ctx.measureText(label).width;
        ctx.fillRect(x, y > 25 ? y - 25 : y, labelWidth + 10, 20);

        // Draw label text
        ctx.fillStyle = '#ffffff';
        ctx.font = '12px Courier New';
        ctx.fillText(
          label,
          x + 5,
          y > 25 ? y - 11 : y + 14
        );
      }
    });
  };

  const checkProximity = (predictions: Detection[]) => {
    const ctx = canvasRef.current;
    if (!ctx) return;

    const vehicles = predictions.filter(p => 
      ['car', 'truck', 'bus', 'motorcycle'].includes(p.class)
    );

    let warningActive = false;
    vehicles.forEach(v => {
      const [,, width, height] = v.bbox;
      const areaRatio = (width * height) / (ctx.width * ctx.height);
      
      const threshold = (1.1 - sensitivity) * 0.2;
      if (areaRatio > threshold) {
        warningActive = true;
      }
    });

    setIsWarning(warningActive);

    if (warningActive) {
      const now = Date.now();
      if (now - lastBeepTime > 500) { // Beep every 500ms if warning
        audioService.beep(880, 150, 0.2);
        setLastBeepTime(now);
      }
    }
  };

  return (
    <div className="flex flex-col h-screen bg-[#05070a] text-white font-sans overflow-hidden relative">
      {/* HUD Corners */}
      <div className="hud-corner top-5 left-5 border-r-0 border-b-0" />
      <div className="hud-corner top-5 right-5 border-l-0 border-b-0" />
      <div className="hud-corner bottom-5 left-5 border-r-0 border-t-0" />
      <div className="hud-corner bottom-5 right-5 border-l-0 border-t-0" />

      {/* Scan Line */}
      <motion.div 
        animate={{ top: ['0%', '100%', '0%'] }}
        transition={{ duration: 4, repeat: Infinity, ease: "linear" }}
        className="scan-line" 
      />

      {/* Header */}
      <header className="absolute top-10 left-10 right-10 z-40 flex items-center justify-between pointer-events-none">
        <div className="flex items-center gap-4">
          <div className="glass-panel px-5 py-2.5 rounded flex items-center gap-3 pointer-events-auto">
            <div className="w-2 h-2 rounded-full bg-[#34c759] shadow-[0_0_8px_#34c759]" />
            <span className="text-sm font-bold tracking-wider uppercase">AI System Active</span>
          </div>
          <div className="glass-panel px-5 py-2.5 rounded pointer-events-auto">
            <h1 className="text-sm font-mono tracking-tight">DRIVEGUARD_V1.0</h1>
          </div>
        </div>
        
        <div className="glass-panel px-5 py-2.5 rounded font-mono text-xs pointer-events-auto">
          CAM_01: {fps}FPS / 720P
        </div>
      </header>

      {/* Main Viewport */}
      <main className="flex-1 relative bg-black flex items-center justify-center overflow-hidden">
        {!isCameraActive ? (
          <div className="flex flex-col items-center gap-8 p-12 text-center max-w-lg glass-panel rounded-lg z-50">
            <div className="w-24 h-24 rounded-full bg-[#007aff]/10 flex items-center justify-center border border-[#007aff]/20">
              <Camera className="w-12 h-12 text-[#007aff]" />
            </div>
            <div>
              <h2 className="text-3xl font-bold mb-3 tracking-tight">INITIALIZE HUD</h2>
              <p className="text-white/50 text-base font-mono">
                SYSTEM READY. MOUNT DEVICE AND START OPTICAL SCANNER.
              </p>
            </div>
            <button
              onClick={startCamera}
              disabled={isModelLoading}
              className="w-full py-5 bg-[#007aff] hover:bg-[#007aff]/80 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold rounded transition-all shadow-[0_0_30px_rgba(0,122,255,0.4)] flex items-center justify-center gap-3 uppercase tracking-widest"
            >
              {isModelLoading ? "LOADING AI ENGINE..." : cameraError ? "RETRY SCANNER" : "START SCANNER"}
            </button>
            {cameraError && (
              <div className="mt-4 p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-500 text-sm font-mono">
                {cameraError}
              </div>
            )}
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="absolute inset-0 w-full h-full object-cover"
            />
            {/* Scanlines overlay */}
            <div className="absolute inset-0 pointer-events-none z-0 opacity-20" 
                 style={{ background: 'repeating-linear-gradient(0deg, transparent, transparent 1px, rgba(255,255,255,0.05) 2px)' }} />
            
            <canvas
              ref={canvasRef}
              className="absolute inset-0 w-full h-full object-cover z-10"
            />
            
            {/* Warning Overlay */}
            <AnimatePresence>
              {isWarning && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="absolute inset-0 pointer-events-none z-20 flex flex-col items-center justify-center"
                >
                  <div className="text-center">
                    <motion.div
                      animate={{ scale: [1, 1.05, 1] }}
                      transition={{ repeat: Infinity, duration: 0.5 }}
                      className="font-mono text-8xl font-bold text-[#ff3b30] drop-shadow-[0_0_20px_rgba(255,59,48,0.5)]"
                    >
                      ALERT<span className="text-2xl opacity-60 ml-2">!</span>
                    </motion.div>
                    <div className="text-xl tracking-[0.3em] uppercase text-[#ff3b30] mt-4 font-bold">
                      Collision Risk Detected
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* HUD Elements */}
            <div className="absolute bottom-10 left-10 right-10 z-30 flex items-end justify-between pointer-events-none">
              {/* Advice Panel */}
              <div className="glass-panel w-80 border-l-4 border-l-[#ffcc00] p-6 pointer-events-auto">
                <div className="text-[10px] uppercase tracking-widest text-white/50 mb-2 font-bold">AI Driving Assistant</div>
                <div className="text-base font-medium leading-relaxed">
                  {isWarning 
                    ? "CRITICAL: Vehicle proximity threshold exceeded. Apply brakes immediately." 
                    : "Scanning environment... Maintain safe following distance."}
                </div>
              </div>

              {/* Telemetry Panel */}
              <div className="glass-panel w-72 p-5 pointer-events-auto font-mono text-xs">
                <div className="flex justify-between mb-3">
                  <span className="opacity-50">SENSITIVITY</span>
                  <span className="text-[#007aff]">{Math.round(sensitivity * 100)}%</span>
                </div>
                <Slider
                  value={[sensitivity]}
                  onValueChange={(val) => setSensitivity(val[0])}
                  max={1}
                  step={0.01}
                  className="mb-4"
                />
                <div className="flex justify-between mb-2">
                  <span>ROAD COND</span>
                  <span className="text-[#007aff]">CLEAR</span>
                </div>
                <div className="flex justify-between">
                  <span>ALERTS</span>
                  <span className={isWarning ? "text-[#ff3b30]" : "text-[#34c759]"}>
                    {isWarning ? "ACTIVE" : "STANDBY"}
                  </span>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
