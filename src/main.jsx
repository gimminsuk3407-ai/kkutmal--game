import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Copy, LogIn, Play, Plus, Send, Timer, Trophy, Users } from "lucide-react";
import { initializeApp } from "firebase/app";
import { getAuth, onAuthStateChanged, signInAnonymously } from "firebase/auth";
import {
  arrayUnion,
  doc,
  getDoc,
  getFirestore,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc
} from "firebase/firestore";
import "./styles.css";

const TURN_SECONDS = 10;
const MAX_LIVES = 3;
const MAX_PLAYERS = 6;

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID
};

const hasFirebaseConfig = Object.values(firebaseConfig).every(Boolean);
const app = hasFirebaseConfig ? initializeApp(firebaseConfig) : null;
const auth = app ? getAuth(app) : null;
const db = app ? getFirestore(app) : null;

function makeRoomCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

function nextDeadline() {
  return Timestamp.fromMillis(Date.now() + TURN_SECONDS * 1000);
}

function firstChar(word) {
  return Array.from(word.trim()).at(0) || "";
}

function lastChar(word) {
  return Array.from(word.trim()).at(-1) || "";
}

function validateWord(word, room) {
  const clean = word.trim();
  if (clean.length < 2) return "? ?? ?? ??? ???.";
  if (!/^[?-?]+$/.test(clean)) return "?? ??? ??? ? ???.";
  if (room.usedWords.includes(clean)) return "?? ??? ????.";
  if (room.lastWord && firstChar(clean) !== lastChar(room.lastWord)) {
    return "'" + lastChar(room.lastWord) + "'? ???? ??? ???? ??.";
  }
  return "";
}

function nextActiveIndex(players, currentIndex) {
  if (players.filter((player) => player.lives > 0).length <= 1) return currentIndex;
  for (let offset = 1; offset <= players.length; offset += 1) {
    const index = (currentIndex + offset) % players.length;
    if (players[index]?.lives > 0) return index;
  }
  return currentIndex;
}

function App() {
  const [user, setUser] = useState(null);
  const [nickname, setNickname] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [activeRoomCode, setActiveRoomCode] = useState("");
  const [room, setRoom] = useState(null);
  const [word, setWord] = useState("");
  const [message, setMessage] = useState("");
  const [remaining, setRemaining] = useState(TURN_SECONDS);
  const [copied, setCopied] = useState(false);

  const roomRef = (code) => doc(db, "rooms", code);

  useEffect(() => {
    if (!auth) return undefined;
    return onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      if (!nextUser) signInAnonymously(auth);
    });
  }, []);

  useEffect(() => {
    if (!activeRoomCode || !db) return undefined;
    return onSnapshot(roomRef(activeRoomCode), (snapshot) => {
      if (!snapshot.exists()) {
        setRoom(null);
        setMessage("?? ?? ? ???.");
        return;
      }
      setRoom({ id: snapshot.id, ...snapshot.data() });
    });
  }, [activeRoomCode]);

  const me = useMemo(() => room?.players.find((player) => player.id === user?.uid), [room, user]);
  const currentPlayer = room?.players[room.currentIndex];
  const isMyTurn = Boolean(room && me && currentPlayer?.id === me.id);
  const requiredChar = room?.lastWord ? lastChar(room.lastWord) : "";

  useEffect(() => {
    if (!room?.deadlineAt || room.status !== "playing") return undefined;
    const tick = () => setRemaining(Math.max(0, Math.ceil((room.deadlineAt.toMillis() - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [room?.deadlineAt, room?.status]);

  useEffect(() => {
    if (!room || !activeRoomCode || !isMyTurn || room.status !== "playing") return;
    if (!room.deadlineAt || room.deadlineAt.toMillis() > Date.now()) return;
    loseLife(activeRoomCode);
  }, [activeRoomCode, isMyTurn, room, remaining]);

  async function createRoom(event) {
    event.preventDefault();
    if (!user) return;
    const cleanNickname = nickname.trim();
    if (!cleanNickname) return setMessage("???? ??? ???.");
    const code = makeRoomCode();
    await setDoc(roomRef(code), {
      hostId: user.uid,
      players: [{ id: user.uid, nickname: cleanNickname, lives: MAX_LIVES }],
      currentIndex: 0,
      lastWord: "",
      usedWords: [],
      history: [],
      deadlineAt: null,
      status: "waiting",
      createdAt: serverTimestamp()
    });
    setActiveRoomCode(code);
    setRoomCode(code);
    setMessage("?? ??????. ???? ??? ?????.");
  }

  async function joinRoom(event) {
    event.preventDefault();
    if (!user) return;
    const code = roomCode.trim().toUpperCase();
    const cleanNickname = nickname.trim();
    if (!code || !cleanNickname) return setMessage("???? ? ??? ?? ??? ???.");
    const snapshot = await getDoc(roomRef(code));
    if (!snapshot.exists()) return setMessage("???? ?? ????.");
    const data = snapshot.data();
    const alreadyJoined = data.players.some((player) => player.id === user.uid);
    if (!alreadyJoined && data.status !== "waiting") return setMessage("?? ??? ????.");
    if (!alreadyJoined && data.players.length >= MAX_PLAYERS) return setMessage("??? ?? 6??? ??? ? ???.");
    if (!alreadyJoined) {
      await updateDoc(roomRef(code), {
        players: arrayUnion({ id: user.uid, nickname: cleanNickname, lives: MAX_LIVES })
      });
    }
    setActiveRoomCode(code);
    setMessage("?????. ??? ???? ??? ?????.");
  }

  async function startGame() {
    if (!room || !activeRoomCode || !user) return;
    if (room.hostId !== user.uid) return setMessage("??? ??? ? ???.");
    if (room.players.length < 2) return setMessage("?? 2?? ??? ??? ? ???.");
    await updateDoc(roomRef(activeRoomCode), { status: "playing", currentIndex: 0, deadlineAt: nextDeadline() });
    setMessage("?? ??!");
  }

  async function submitWord(event) {
    event.preventDefault();
    if (!room || !activeRoomCode || !me || room.status !== "playing") return;
    const cleanWord = word.trim();
    const error = validateWord(cleanWord, room);
    if (error) return setMessage(error);
    if (!isMyTurn) return setMessage("??? ?? ????.");
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(roomRef(activeRoomCode));
      if (!snapshot.exists()) return;
      const latest = snapshot.data();
      if (latest.status !== "playing" || latest.players[latest.currentIndex].id !== me.id) return;
      transaction.update(roomRef(activeRoomCode), {
        lastWord: cleanWord,
        usedWords: [...latest.usedWords, cleanWord],
        history: [{ word: cleanWord, nickname: me.nickname, createdAt: Date.now() }, ...latest.history].slice(0, 30),
        currentIndex: nextActiveIndex(latest.players, latest.currentIndex),
        deadlineAt: nextDeadline()
      });
    });
    setWord("");
    setMessage("???. ?? ?????.");
  }

  async function loseLife(code) {
    if (!room || !me) return;
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(roomRef(code));
      if (!snapshot.exists()) return;
      const latest = snapshot.data();
      const timedOutPlayer = latest.players[latest.currentIndex];
      if (latest.status !== "playing" || timedOutPlayer.id !== me.id) return;
      if (!latest.deadlineAt || latest.deadlineAt.toMillis() > Date.now()) return;
      const players = latest.players.map((player) => player.id === timedOutPlayer.id ? { ...player, lives: Math.max(0, player.lives - 1) } : player);
      const alive = players.filter((player) => player.lives > 0);
      if (alive.length === 1) {
        transaction.update(roomRef(code), { players, status: "finished", winner: alive[0], deadlineAt: null });
      } else {
        transaction.update(roomRef(code), { players, currentIndex: nextActiveIndex(players, latest.currentIndex), deadlineAt: nextDeadline() });
      }
    });
  }

  async function copyRoomCode() {
    if (!activeRoomCode) return;
    await navigator.clipboard.writeText(activeRoomCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  if (!hasFirebaseConfig) {
    return <main className="app-shell"><section className="game-panel setup-missing"><p className="eyebrow">Firebase Setup</p><h1>?? ??? ????</h1><p>Firebase ? ? ?? ?? .env? ??? ? ?? ???? ??? ??? ? ???.</p></section></main>;
  }

  return (
    <main className="app-shell">
      <section className="game-panel">
        <header className="top-bar">
          <div><p className="eyebrow">Korean Word Chain</p><h1>???? ??</h1></div>
          {activeRoomCode && <button className="icon-button" onClick={copyRoomCode} title="? ?? ??"><Copy size={19} /><span>{copied ? "???" : activeRoomCode}</span></button>}
        </header>

        {room?.status === "finished" && room.winner ? (
          <section className="winner-view" aria-live="polite"><Trophy size={78} /><p>??</p><strong>{room.winner.nickname}</strong></section>
        ) : (
          <>
            <section className="setup-grid">
              <form className="control-card" onSubmit={createRoom}><label htmlFor="nickname">???</label><input id="nickname" value={nickname} maxLength={14} onChange={(e) => setNickname(e.target.value)} placeholder="?: ???" /><button type="submit"><Plus size={18} />? ???</button></form>
              <form className="control-card" onSubmit={joinRoom}><label htmlFor="roomCode">? ??</label><input id="roomCode" value={roomCode} maxLength={8} onChange={(e) => setRoomCode(e.target.value.toUpperCase())} placeholder="ABC123" /><button type="submit"><LogIn size={18} />????</button></form>
            </section>
            {room && <section className="play-area">
              <div className="status-strip"><div><Users size={19} /><span>{room.players.length}/{MAX_PLAYERS}</span></div><div className={remaining <= 3 ? "danger" : ""}><Timer size={19} /><span>{room.status === "waiting" ? "???" : remaining + "?"}</span></div></div>
              <div className="players">{room.players.map((player) => <div className={"player " + (currentPlayer?.id === player.id ? "active" : "")} key={player.id}><span>{player.nickname}</span><strong>{"?".repeat(player.lives) || "0"}</strong></div>)}</div>
              {room.status === "waiting" && <button className="start-button" onClick={startGame} type="button"><Play size={18} />?? ??</button>}
              <div className="word-board"><p>??? ??</p><strong>{room.lastWord || "? ??? ?????"}</strong>{requiredChar && <span>?? ?? ??: {requiredChar}</span>}</div>
              <form className="word-form" onSubmit={submitWord}><input value={word} disabled={!isMyTurn || room.status !== "playing"} onChange={(e) => setWord(e.target.value)} placeholder={isMyTurn ? "?? ??" : "?? ??"} /><button disabled={!isMyTurn || room.status !== "playing"} type="submit"><Send size={18} />??</button></form>
              <ol className="history">{room.history.map((entry) => <li key={entry.word + entry.createdAt}><span>{entry.word}</span><small>{entry.nickname}</small></li>)}</ol>
            </section>}
          </>
        )}
        {message && <p className="message">{message}</p>}
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
