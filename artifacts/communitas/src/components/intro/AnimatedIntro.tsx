import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import crestUrl from "@/assets/lns-crest.png";

// Crest is square — 55vmin gives a strong presence centered on screen
// without crowding the text below it.
const CREST_VMIN = 55;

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
    const holdMs = reduceMotion ? 800 : 2400;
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
        <div style={stackStyle}>
          <img src={crestUrl} alt="" style={crestStyle} draggable={false} />
          <div style={{ ...dividerStyle, opacity: 0.7, transform: "scaleX(1)" }} />
          <div style={{ ...supertitleStyle, opacity: 0.55 }}>LIONS NOT SHEEP</div>
          <div style={{ ...titleStyle, opacity: 1 }}>THE DEN</div>
        </div>
      </motion.div>
    );
  }

  // Frame 0 is pure black — matches the static native splash exactly.
  // Beat 1: crest settles in.
  // Beat 2: divider expands center-out.
  // Beat 3: "LIONS NOT SHEEP" fades up (subdued).
  // Beat 4: "THE DEN" fades up (hero).
  return (
    <motion.div
      data-testid="animated-intro"
      aria-hidden
      initial={{ opacity: 1 }}
      animate={{ opacity: exiting ? 0 : 1 }}
      transition={{ duration: 0.38, ease: "easeOut" }}
      style={overlayStyle}
    >
      <div style={stackStyle}>
        <motion.img
          src={crestUrl}
          alt=""
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
          style={{ ...crestStyle, willChange: "transform, opacity" }}
          draggable={false}
        />
        <motion.div
          initial={{ scaleX: 0, opacity: 0 }}
          animate={{ scaleX: 1, opacity: 0.7 }}
          transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1], delay: 0.7 }}
          style={{ ...dividerStyle, transformOrigin: "center", willChange: "transform, opacity" }}
        />
        <motion.div
          initial={{ opacity: 0, y: 5 }}
          animate={{ opacity: 0.55, y: 0 }}
          transition={{ duration: 0.45, ease: "easeOut", delay: 1.1 }}
          style={{ ...supertitleStyle, willChange: "transform, opacity" }}
        >
          LIONS NOT SHEEP
        </motion.div>
        <motion.div
          initial={{ opacity: 0, y: 5 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: "easeOut", delay: 1.55 }}
          style={{ ...titleStyle, willChange: "transform, opacity" }}
        >
          THE DEN
        </motion.div>
      </div>
    </motion.div>
  );
}

const overlayStyle: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 2147483646,
  backgroundColor: "#000000",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  overflow: "hidden",
  pointerEvents: "none",
};

const stackStyle: React.CSSProperties = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "min(1.8vh, 16px)",
};

const crestStyle: React.CSSProperties = {
  width: `${CREST_VMIN}vmin`,
  height: "auto",
  userSelect: "none",
  pointerEvents: "none",
  marginBottom: "min(1.5vh, 10px)",
};

const dividerStyle: React.CSSProperties = {
  width: `${CREST_VMIN * 0.55}vmin`,
  height: 1,
  background:
    "linear-gradient(to right, rgba(255,255,255,0) 0%, rgba(255,255,255,0.75) 50%, rgba(255,255,255,0) 100%)",
};

const supertitleStyle: React.CSSProperties = {
  color: "#ffffff",
  fontSize: "clamp(10px, 3vmin, 16px)",
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: "0.5em",
  paddingLeft: "0.5em",
  fontFamily: "'Barlow Condensed', sans-serif",
  userSelect: "none",
};

const titleStyle: React.CSSProperties = {
  color: "#ffffff",
  fontSize: "clamp(26px, 9vmin, 52px)",
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: "0.55em",
  paddingLeft: "0.55em",
  fontFamily: "'Barlow Condensed', sans-serif",
  userSelect: "none",
};
