const express = require("express");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const mongoose = require("mongoose");
const http = require("http");
const socketIo = require("socket.io");
const Sentiment = require("sentiment");
require("dotenv").config();
const connectDB = require("./config/db");
const crypto = require("crypto");

// [IMPROVEMENT H9] Validate required environment variables at startup.
const requiredEnv = ["JWT_SECRET", "MONGODB_URL"];
const missingEnv = requiredEnv.filter((name) => !process.env[name]);
if (missingEnv.length > 0) {
  console.error(`Missing required environment variables: ${missingEnv.join(", ")}`);
  process.exit(1);
}

// [IMPROVEMENT H8] Public base URL for upload links and an origin allowlist for CORS.
const PUBLIC_BASE_URL = (
  process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`
).replace(/\/$/, "");
const DEFAULT_CORS_ORIGINS = [
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:5175",
  "http://localhost:5176",
  "http://localhost:5177",
];
const CORS_ORIGINS = (process.env.CORS_ORIGINS || DEFAULT_CORS_ORIGINS.join(","))
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || CORS_ORIGINS.includes(origin)) return callback(null, true);
    return callback(new Error("Not allowed by CORS"));
  },
  methods: ["GET", "POST"],
};

const MAX_MESSAGE_LENGTH = 2000;
const MAX_AVATAR_SIZE = 5 * 1024 * 1024; // 5 MB
const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024; // 10 MB

const sentiment = new Sentiment();

const requestLogger = (req, res, next) => {
  if (process.env.NODE_ENV !== "production") {
    console.log(`${req.method} ${req.url}`);
  }
  next();
};

// [IMPROVEMENT H7] Small in-memory rate limiter (no extra dependency).
const rateLimitMaps = [];
function rateLimit({ windowMs, max, message }) {
  const hits = new Map();
  rateLimitMaps.push(hits);
  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader("Retry-After", Math.ceil((entry.resetAt - now) / 1000));
      return res.status(429).json({ error: message || "Too many requests. Try again later." });
    }
    next();
  };
}
// Clean up expired limiter entries so the maps do not grow forever.
setInterval(() => {
  const now = Date.now();
  for (const hits of rateLimitMaps) {
    for (const [k, v] of hits.entries()) if (v.resetAt <= now) hits.delete(k);
  }
}, 10 * 60 * 1000).unref();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: "Too many attempts. Try again later.",
});
const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: "Too many messages. Slow down.",
});

const app = express();
const server = http.createServer(app);
const io = socketIo(server, { cors: corsOptions });

// Middleware
app.use(requestLogger);
app.use(cors(corsOptions));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));

// Create uploads directory if it doesn't exist
const uploadDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir);
  console.log("Created uploads directory");
}

// [IMPROVEMENT H6] Server-side upload limits, type filters, and safe file names.
const MIME_EXTENSIONS = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "application/zip": ".zip",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
};
const AVATAR_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const ATTACHMENT_TYPES = Object.keys(MIME_EXTENSIONS);
const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = MIME_EXTENSIONS[file.mimetype] || "";
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${ext}`);
  },
});
function makeUploader(allowedTypes, maxSize) {
  return multer({
    storage: uploadStorage,
    limits: { fileSize: maxSize, files: 1 },
    fileFilter: (req, file, cb) => {
      if (!allowedTypes.includes(file.mimetype)) {
        return cb(new multer.MulterError("LIMIT_UNEXPECTED_FILE", file.fieldname));
      }
      cb(null, true);
    },
  });
}
const avatarUpload = makeUploader(AVATAR_TYPES, MAX_AVATAR_SIZE);
const messageUpload = makeUploader(ATTACHMENT_TYPES, MAX_ATTACHMENT_SIZE);

// Turn Multer errors (size or type) into clean 400 responses.
function uploadErrorHandler(err, req, res, next) {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "File is too large" });
    }
    if (err.code === "LIMIT_UNEXPECTED_FILE") {
      return res.status(400).json({ error: "File type is not allowed" });
    }
    return res.status(400).json({ error: "Invalid upload" });
  }
  return next(err);
}

// Serve static files from uploads directory with CORS
app.use(
  "/uploads",
  express.static(uploadDir, {
    setHeaders: (res, path) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader("X-Content-Type-Options", "nosniff");
    },
  }),
);

// Web Push
const webpush = require("web-push");
// Load VAPID keys from env or generate new ones and print a warning
const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY;
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY;
if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
  console.warn(
    "VAPID keys are missing in environment. Web Push will not work until keys are provided.",
  );
} else {
  webpush.setVapidDetails(
    "mailto:admin@thechat.example",
    VAPID_PUBLIC,
    VAPID_PRIVATE,
  );
}

// Simple in-memory subscriptions store (replace with DB for production)
const subscriptions = new Map();

app.get("/vapidPublicKey", (req, res) => {
  if (!VAPID_PUBLIC)
    return res.status(500).json({ error: "VAPID key not configured" });
  res.json({ publicKey: VAPID_PUBLIC });
});

const User = require("./models/User");
const authRoutes = require("./Routes/AuthRoute");
app.use("/login", authLimiter);
app.use("/signup", authLimiter);
app.use("/", authRoutes);

const activeUsers = new Map();

// [IMPROVEMENT E1] War-room emotion engine.
// Maps text to one clear emotion (label, emoji, intensity). It uses keyword
// signals first, then falls back to the sentiment library score.
const EMOTION_SIGNALS = [
  {
    label: "critical",
    emoji: "\u{1F6A8}",
    tone: "alert",
    weight: 3,
    keywords: [
      "emergency", "urgent", "critical", "red alert", "sos", "mayday",
      "immediately", "crisis", "code red", "fall back", "retreat",
    ],
  },
  {
    label: "angry",
    emoji: "\u{1F621}",
    tone: "negative",
    weight: 2.5,
    keywords: [
      "angry", "furious", "unacceptable", "ridiculous", "stupid", "hate",
      "nonsense", "how dare",
    ],
  },
  {
    label: "frustrated",
    emoji: "\u{1F624}",
    tone: "negative",
    weight: 2,
    keywords: [
      "frustrated", "stuck", "blocked", "annoying", "broken", "come on",
      "again", "failed", "wasted",
    ],
  },
  {
    label: "worried",
    emoji: "\u{1F61F}",
    tone: "negative",
    weight: 1.8,
    keywords: [
      "risk", "danger", "worried", "concerned", "careful", "threat",
      "warning", "problem", "issue", "trouble", "not sure",
    ],
  },
  {
    label: "confident",
    emoji: "\u{1F60E}",
    tone: "positive",
    weight: 2.2,
    keywords: [
      "confident", "ready", "locked", "we got this", "plan is ready",
      "clear", "roger", "copy that", "on it", "secured", "mission ready",
    ],
  },
  {
    label: "excited",
    emoji: "\u{1F929}",
    tone: "positive",
    weight: 2.5,
    keywords: [
      "let's go", "lets go", "go go", "attack", "launch", "push", "strike",
      "win", "victory", "amazing", "awesome", "brilliant", "firepower",
      "move in",
    ],
  },
  {
    label: "happy",
    emoji: "\u{1F604}",
    tone: "positive",
    weight: 1.4,
    keywords: [
      "haha", "great", "good job", "nice", "well done", "love it", "thanks",
      "thank you", "yes", "nice work",
    ],
  },
  {
    label: "sad",
    emoji: "\u{1F622}",
    tone: "negative",
    weight: 2.2,
    keywords: [
      "sad", "lost", "sorry", "unfortunately", "missed", "bad news", "down",
      "bad day",
    ],
  },
  {
    label: "focused",
    emoji: "\u{1F914}",
    tone: "neutral",
    weight: 1.2,
    keywords: [
      "maybe", "perhaps", "think", "consider", "what if", "should we",
      "hold on", "idea", "plan", "option", "intel",
    ],
  },
];

const EMOJI_ONLY_RE = /^(?:\p{Extended_Pictographic}|\uFE0F|\u200D|\u20E3|\s)+$/u;

function hasKeyword(lowerText, keyword) {
  if (keyword.includes(" ")) return lowerText.includes(keyword);
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(lowerText);
}

function analyzeEmotion(text) {
  const clean = String(text || "").trim();
  const result = sentiment.analyze(clean);
  const lower = clean.toLowerCase();

  // Punctuation and ALL CAPS give volume to the emotion.
  const exclamations = (clean.match(/!/g) || []).length;
  const capsWords = clean
    .split(/\s+/)
    .filter((w) => w.length > 2 && w === w.toUpperCase() && /[A-Z]/.test(w)).length;

  let best = null;
  for (const signal of EMOTION_SIGNALS) {
    let hits = 0;
    for (const keyword of signal.keywords) {
      if (hasKeyword(lower, keyword)) hits += 1;
    }
    if (hits > 0) {
      const strength = hits * signal.weight;
      if (!best || strength > best.strength) {
        best = { ...signal, strength };
      }
    }
  }

  const score = result.score + exclamations * 0.4 + capsWords * 0.8;

  // [IMPROVEMENT E1] Fallback when no keyword matched: use sentiment score.
  if (!best) {
    if (score >= 6) best = { label: "excited", emoji: "\u{1F929}", tone: "positive" };
    else if (score >= 2) best = { label: "happy", emoji: "\u{1F604}", tone: "positive" };
    else if (score > 0) best = { label: "calm", emoji: "\u{1F642}", tone: "positive" };
    else if (score <= -6) best = { label: "angry", emoji: "\u{1F621}", tone: "negative" };
    else if (score <= -2) best = { label: "upset", emoji: "\u{1F622}", tone: "negative" };
    else if (score < 0) best = { label: "worried", emoji: "\u{1F61F}", tone: "negative" };
    else best = { label: "neutral", emoji: "\u{1F610}", tone: "neutral" };
  }

  // An emoji-only message keeps its own emoji as the emotion.
  if (clean && EMOJI_ONLY_RE.test(clean)) {
    return {
      sentiment: "emoji",
      label: "emoji",
      emoji: clean,
      tone: "neutral",
      score: 1,
      intensity: 1,
    };
  }

  const intensity = Math.min(
    1,
    Math.round((Math.min(Math.abs(score), 10) / 10 + (best.strength ? 0.4 : 0)) * 100) / 100,
  );

  return {
    sentiment: best.label,
    label: best.label,
    emoji: best.emoji,
    tone: best.tone,
    score: Number(score.toFixed(2)),
    intensity,
  };
}

// Connect to MongoDB before starting server
connectDB()
  .then(() => {
    console.log(" Database connection established");
  })
  .catch((err) => {
    console.error("Failed to connect to database:", err);
    process.exit(1);
  });

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  socket.on("authenticate", async (token) => {
    try {
      const jwt = require("jsonwebtoken");
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id).select(
        "username profilePicture",
      );

      if (user) {
        socket.userId = decoded.id;
        socket.username = user.username;
        activeUsers.set(decoded.id, {
          socketId: socket.id,
          username: user.username,
          profilePicture: user.profilePicture,
        });

        io.emit("userCountUpdate", {
          count: activeUsers.size,
          onlineUsers: Array.from(activeUsers.values()).map((u) => ({
            username: u.username,
            profilePicture: u.profilePicture,
          })),
        });

        console.log(`User ${user.username} authenticated and joined`);
      }
    } catch (error) {
      console.error("Authentication error:", error);
      socket.emit("authError", "Invalid token");
    }
  });

  socket.on("disconnect", () => {
    if (socket.userId) {
      activeUsers.delete(socket.userId);

      io.emit("userCountUpdate", {
        count: activeUsers.size,
        onlineUsers: Array.from(activeUsers.values()).map((u) => ({
          username: u.username,
          profilePicture: u.profilePicture,
        })),
      });

      console.log(`User ${socket.username} disconnected`);
    }
  });
});
const jwt = require("jsonwebtoken");

const authenticateToken = (req, res, next) => {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).json({ error: "Access token required" });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(403).json({ error: "Invalid or expired token" });
  }
};

// Push notification subscription endpoints (must be after authenticateToken is defined)
app.post("/subscribe", authenticateToken, (req, res) => {
  const sub = req.body.subscription;
  if (!sub) return res.status(400).json({ error: "Subscription required" });
  subscriptions.set(req.user.id, sub);
  res.json({ message: "Subscribed" });
});

app.post("/unsubscribe", authenticateToken, (req, res) => {
  subscriptions.delete(req.user.id);
  res.json({ message: "Unsubscribed" });
});

const messageSchema = new mongoose.Schema({
  user: { type: String, required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  message: { type: String, default: "" },
  fileUrl: String,
  fileName: String,
  // [IMPROVEMENT E2] Store the richer emotion result.
  emotion: {
    sentiment: String,
    label: String,
    emoji: String,
    tone: String,
    score: Number,
    intensity: Number,
  },
  seenBy: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }], // Track who has seen this message
  createdAt: { type: Date, default: Date.now },
});

const Message = mongoose.model("Message", messageSchema);

app.post(
  "/messages",
  authenticateToken,
  writeLimiter,
  messageUpload.single("file"),
  uploadErrorHandler,
  async (req, res) => {
    try {
      const { message } = req.body;
      if (!message && !req.file) {
        return res.status(400).json({ error: "Message or file required" });
      }
      if (typeof message === "string" && message.length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({
          error: `Message must be at most ${MAX_MESSAGE_LENGTH} characters`,
        });
      }

      const authenticatedUser = await User.findById(req.user.id);
      if (!authenticatedUser) {
        return res.status(404).json({ error: "User not found" });
      }

      let fileUrl = null;
      if (req.file) fileUrl = `${PUBLIC_BASE_URL}/uploads/${req.file.filename}`;

      // Analyze emotion if there's a text message
      let emotion = null;
      if (message && message.trim()) {
        emotion = analyzeEmotion(message);
      }

      const newMessage = new Message({
        user: authenticatedUser.username,
        userId: authenticatedUser._id,
        message: message || "",
        fileUrl,
        fileName: req.file ? req.file.originalname : null,
        emotion: emotion,
        seenBy: [authenticatedUser._id], // Sender automatically sees their own message
      });

      await newMessage.save();

      // Broadcast new message to all connected users
      const messageWithUserData = {
        ...newMessage.toObject(),
        user: authenticatedUser.username,
        userProfilePicture: authenticatedUser.profilePicture,
        seenCount: 1, // Sender has seen it
        seenByCurrentUser: false, // Will be true for sender on their end
      };

      io.emit("newMessage", messageWithUserData);

      // Send notification to all users (including sender for confirmation)
      io.emit("notification", {
        type: "newMessage",
        message: `${authenticatedUser.username} sent a message`,
        user: authenticatedUser.username,
        profilePicture: authenticatedUser.profilePicture,
        timestamp: new Date(),
        senderId: authenticatedUser._id.toString(), // Add sender ID so frontend can handle it
      });

      // Also send web-push notifications to subscribed users
      if (VAPID_PUBLIC && VAPID_PRIVATE) {
        const payload = JSON.stringify({
          title: "New message",
          body: `${authenticatedUser.username}: ${message ? message.slice(0, 100) : "Sent a file"}`,
          icon: authenticatedUser.profilePicture || "/favicon.ico",
          url: "/chat",
        });

        subscriptions.forEach((sub, userId) => {
          try {
            webpush.sendNotification(sub, payload).catch((err) => {
              console.error("Push error for user", userId, err);
              // remove invalid subscription
              if (err.statusCode === 410 || err.statusCode === 404)
                subscriptions.delete(userId);
            });
          } catch (err) {
            console.error("Push send exception:", err);
          }
        });
      }

      res.status(201).json(newMessage);
    } catch (err) {
      console.error("Error creating message:", err);
      res.status(500).json({ error: "Server error", details: err.message });
    }
  },
);

app.get("/messages", authenticateToken, async (req, res) => {
  try {
    const messages = await Message.find({
      userId: { $exists: true, $ne: null },
    }).sort({ createdAt: 1 });

    const messagesWithCurrentUserData = await Promise.all(
      messages.map(async (msg) => {
        if (!msg.userId) {
          return {
            ...msg.toObject(),
            userProfilePicture: null,
            seenByCurrentUser: false,
            seenCount: 0,
            seenBy: [],
          };
        }

        const user = await User.findById(msg.userId).select(
          "username profilePicture",
        );

        // Safe handling for seenBy array (may not exist in old messages)
        const seenByArray = msg.seenBy || [];
        const seenByCurrentUser =
          seenByArray.length > 0 &&
          seenByArray.some((id) => id.toString() === req.user.id);

        return {
          ...msg.toObject(),
          user: user ? user.username : msg.user,
          userProfilePicture: user ? user.profilePicture : null,
          seenByCurrentUser,
          seenCount: seenByArray.length,
          seenBy: seenByArray, // Ensure seenBy is always an array
        };
      }),
    );

    res.json(messagesWithCurrentUserData);
  } catch (err) {
    console.error("Error fetching messages:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// Mark messages as seen
app.post("/messages/mark-seen", authenticateToken, async (req, res) => {
  try {
    const { messageIds } = req.body;
    const userId = req.user.id;

    if (!messageIds || !Array.isArray(messageIds)) {
      return res.status(400).json({ error: "messageIds array required" });
    }

    // Filter out invalid message IDs
    const validMessageIds = messageIds.filter(
      (id) => typeof id === "string" && mongoose.isValidObjectId(id),
    );

    if (validMessageIds.length === 0) {
      return res.json({ success: true, message: "No valid message IDs" });
    }

    // [IMPROVEMENT H10] Only update messages that actually gained this user.
    // Skip the sender's own messages and messages already seen by this user.
    const toMark = await Message.find(
      {
        _id: { $in: validMessageIds },
        userId: { $ne: userId },
        seenBy: { $ne: userId },
      },
      { _id: 1 },
    );
    const changedIds = toMark.map((m) => m._id.toString());

    if (changedIds.length > 0) {
      await Message.updateMany(
        { _id: { $in: changedIds } },
        { $addToSet: { seenBy: userId } },
      );

      // Emit socket event only for messages that changed.
      io.emit("messages-seen", { userId, messageIds: changedIds });
    }

    res.json({ success: true, changed: changedIds.length });
  } catch (err) {
    console.error("Error marking messages as seen:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// [PROFILE] Default about text, used when a user has not set one yet.
const DEFAULT_ABOUT = "Hey there! I am using ChatRoom.";
const MAX_ABOUT_LENGTH = 139;
const MAX_USERNAME_LENGTH = 30;

app.get("/me", authenticateToken, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("-password");
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    res.json({
      ...user.toObject(),
      id: user._id,
      about: user.about || DEFAULT_ABOUT,
      joinedAt: user.createdAt,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

// [PROFILE] Public profile of one user, for the contact info view.
app.get("/users/:id/profile", authenticateToken, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: "Invalid user id" });
  }
  try {
    const user = await User.findById(req.params.id).select(
      "username profilePicture about createdAt",
    );
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }
    res.json({
      id: user._id,
      username: user.username,
      profilePicture: user.profilePicture,
      about: user.about || DEFAULT_ABOUT,
      joinedAt: user.createdAt,
      online: activeUsers.has(String(user._id)),
      isMe: String(user._id) === String(req.user.id),
    });
  } catch (err) {
    console.error("Error fetching profile:", err);
    res.status(500).json({ error: "Server error" });
  }
});

// [PROFILE] Update your name and about text, like WhatsApp profile editing.
app.post("/profile", authenticateToken, writeLimiter, async (req, res) => {
  try {
    const { username, about } = req.body || {};
    const updates = {};

    if (username !== undefined) {
      const cleanName = String(username).trim();
      if (cleanName.length < 2 || cleanName.length > MAX_USERNAME_LENGTH) {
        return res.status(400).json({
          error: `Name must be between 2 and ${MAX_USERNAME_LENGTH} characters`,
        });
      }
      updates.username = cleanName;
    }

    if (about !== undefined) {
      const cleanAbout = String(about).trim();
      if (cleanAbout.length > MAX_ABOUT_LENGTH) {
        return res.status(400).json({
          error: `About must be at most ${MAX_ABOUT_LENGTH} characters`,
        });
      }
      updates.about = cleanAbout || DEFAULT_ABOUT;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    const user = await User.findByIdAndUpdate(req.user.id, updates, {
      new: true,
      runValidators: true,
    }).select("-password");
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    // Keep the online list showing the new name.
    const online = activeUsers.get(String(user._id));
    if (online) {
      online.username = user.username;
      io.emit("userCountUpdate", {
        count: activeUsers.size,
        onlineUsers: Array.from(activeUsers.values()).map((u) => ({
          username: u.username,
          profilePicture: u.profilePicture,
        })),
      });
    }

    res.json({
      message: "Profile updated",
      user: {
        ...user.toObject(),
        id: user._id,
        about: user.about || DEFAULT_ABOUT,
        joinedAt: user.createdAt,
      },
    });
  } catch (err) {
    console.error("Error updating profile:", err);
    res.status(500).json({ error: "Server error" });
  }
});

app.post(
  "/profile-picture",
  authenticateToken,
  writeLimiter,
  avatarUpload.single("profilePicture"),
  uploadErrorHandler,
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      // Extra safety: delete the file and reject if the type check fails.
      if (!AVATAR_TYPES.includes(req.file.mimetype)) {
        fs.unlink(req.file.path, () => {});
        return res.status(400).json({ error: "Please upload an image file" });
      }

      const profilePictureUrl = `${PUBLIC_BASE_URL}/uploads/${req.file.filename}`;

      const user = await User.findByIdAndUpdate(
        req.user.id,
        { profilePicture: profilePictureUrl },
        { new: true },
      ).select("-password");

      res.json({
        message: "Profile picture updated successfully",
        user: {
          ...user.toObject(),
          id: user._id,
          about: user.about || DEFAULT_ABOUT,
          joinedAt: user.createdAt,
        },
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Server error" });
    }
  },
);

// [IMPROVEMENT H5] Maintenance routes exist only outside production.
if (process.env.NODE_ENV !== "production") {
app.get("/debug/messages", authenticateToken, async (req, res) => {
  try {
    const messages = await Message.find().sort({ createdAt: 1 });
    res.json(messages);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

app.post("/cleanup/messages", authenticateToken, async (req, res) => {
  try {
    const result = await Message.deleteMany({
      $or: [{ userId: { $exists: false } }, { userId: null }],
    });
    res.json({
      message: `Cleaned up ${result.deletedCount} messages without userId`,
      deletedCount: result.deletedCount,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
