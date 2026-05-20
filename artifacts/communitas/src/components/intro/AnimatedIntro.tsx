import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import wordmarkUrl from "@/assets/intro-wordmark.png";

// Splash math: wordmark is 1100px wide on a 2732px square canvas (40.26%).
// iOS crops the splash to fill the viewport, so the wordmark renders at the
// same fraction of the device's smaller dimension. Use vmin to match.
const WORDMARK_VMIN = 40;

interface AnimatedIntroProps {
  onComplete: () => void;
  onMounted?: () => void;
  holdForReadiness?: boolean;
}

export default function AnimatedIntro({
  onComplete,
  onMounted,
  holdForReadiness = false,
}: AnimatedIntroProps) {
  const reduceMotion = useReducedMotion();
  const [scriptDone, setScriptDone] = useState(false);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    onMounted?.();
  }, [onMounted]);

  useEffect(() => {
    const holdMs = reduceMotion ? 800 : 2200;
    const t = window.setTimeout(() => setScriptDone(true), holdMs);
    return () => window.clearTimeout(t);
  }, [reduceMotion]);

  useEffect(() => {
    if (!scriptDone || holdForReadiness) return;
    const exitMs = reduceMotion ? 280 : 380;
    setExiting(true);
    const t = window.setTimeout(() => onComplete(), exitMs + 30);
    return () => window.clearTimeout(t);
  }, [scriptDone, holdForReadiness, reduceMotion, onComplete]);

  // Reduced motion: render final composition; only cross-fade overlay on exit.
  if (reduceMotion) {
    return (
      <motion.div
        data-testid="animated-intro"
        aria-hidden
        initial={{ opacity: 1 }}
        animate={{ opacity: exiting ? 0 : 1 }}
        transition={{ duration: 0.28, ease: "easeOut" }}
        style={overlayStyle}
      >
        <div style={{ ...glowStyle, opacity: 0.32 }} />
        <div style={stackStyle}>
          <img src={wordmarkUrl} alt="" style={wordmarkStyle} draggable={false} />
          <div style={{ ...dividerStyle, opacity: 0.85, transform: "scaleX(1)" }} />
          <div style={{ ...subtitleStyle, opacity: 0.95 }}>THE BROTHERHOOD</div>
        </div>
      </motion.div>
    );
  }

  // Frame 0 matches the static splash (same vignette, glow at resting
  // intensity, wordmark at same vmin-derived size). Wordmark settles with a
  // subtle fade+scale; divider and subtitle reveal as separate beats.
  return (
    <motion.div
      data-testid="animated-intro"
      aria-hidden
      initial={{ opacity: 1 }}
      animate={{ opacity: exiting ? 0 : 1 }}
      transition={{ duration: 0.38, ease: "easeOut" }}
      style={overlayStyle}
    >
      <motion.div
        initial={{ opacity: 0.32, scale: 0.96 }}
        animate={{ opacity: [0.32, 0.6, 0.38], scale: [0.96, 1.04, 1] }}
        transition={{ duration: 1.8, ease: "easeInOut", times: [0, 0.55, 1], delay: 0.1 }}
        style={{ ...glowStyle, willChange: "opacity, transform" }}
      />

      <motion.div
        aria-hidden
        initial={{ opacity: 0, scale: 0.6 }}
        animate={{ opacity: [0, 0.35, 0], scale: [0.6, 1.25, 1.55] }}
        transition={{ duration: 1.6, ease: [0.16, 1, 0.3, 1], delay: 0.55 }}
        style={ringStyle}
      />

      <div style={stackStyle}>
        <motion.img
          src={wordmarkUrl}
          alt=""
          initial={{ opacity: 0.92, scale: 0.97 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
          style={{ ...wordmarkStyle, willChange: "transform, opacity" }}
          draggable={false}
        />
        <motion.div
          initial={{ scaleX: 0, opacity: 0 }}
          animate={{ scaleX: 1, opacity: 0.85 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1], delay: 0.6 }}
          style={{ ...dividerStyle, transformOrigin: "center", willChange: "transform, opacity" }}
        />
        <motion.div
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 0.95, y: 0 }}
          transition={{ duration: 0.55, ease: "easeOut", delay: 1.05 }}
          style={{ ...subtitleStyle, willChange: "transform, opacity" }}
        >
          THE BROTHERHOOD
        </motion.div>
      </div>
    </motion.div>
  );
}

const overlayStyle: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 2147483646,
  backgroundColor: "#111111",
  backgroundImage:
    "radial-gradient(ellipse at center, #1f1f1f 0%, #171717 55%, #0a0a0a 100%)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  overflow: "hidden",
  pointerEvents: "none",
};

const glowStyle: React.CSSProperties = {
  position: "absolute",
  width: "70vmin",
  height: "70vmin",
  borderRadius: "50%",
  background:
    "radial-gradient(circle, rgba(168,28,28,0.55) 0%, rgba(122,26,26,0.18) 45%, rgba(0,0,0,0) 70%)",
  filter: "blur(2px)",
};

const stackStyle: React.CSSProperties = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "min(2.4vh, 22px)",
};

const wordmarkStyle: React.CSSProperties = {
  width: `${WORDMARK_VMIN}vmin`,
  height: "auto",
  userSelect: "none",
  pointerEvents: "none",
};

const ringStyle: React.CSSProperties = {
  position: "absolute",
  width: "70vmin",
  height: "70vmin",
  borderRadius: "50%",
  border: "1px solid rgba(168, 28, 28, 0.5)",
  boxShadow: "0 0 32px rgba(168, 28, 28, 0.18) inset",
  pointerEvents: "none",
};

const dividerStyle: React.CSSProperties = {
  width: `${WORDMARK_VMIN * 0.6}vmin`,
  height: 1,
  background:
    "linear-gradient(to right, rgba(255,255,255,0) 0%, rgba(255,255,255,0.85) 50%, rgba(255,255,255,0) 100%)",
};

const subtitleStyle: React.CSSProperties = {
  color: "#f4f4f5",
  fontSize: "clamp(11px, 1.9vw, 16px)",
  fontWeight: 600,
  textTransform: "uppercase",
  letterSpacing: "0.42em",
  paddingLeft: "0.42em",
  fontFamily:
    "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  userSelect: "none",
};
