import { useEffect, useState, useRef, useMemo, Fragment } from "react";
import { useNavigate } from "react-router-dom";
import io from "socket.io-client";
import {
  User,
  Settings,
  Send,
  Bell,
  LogOut,
  Home,
  Moon,
  Sun,
  Monitor,
  Paperclip,
  Volume2,
  VolumeX,
  ArrowDown,
  Smile,
  Type,
  Minimize2,
  Check,
  CheckCheck,
} from "lucide-react";
import { useAuth } from "./useAuth.jsx";
import { API_URL, apiRequest } from "./api/client.js";
import "./chat.css";

const ICONS = {
  users: "\u{1F465}",
  messages: "\u{1F4AC}",
  attachment: "\u{1F4CE}",
  mood: "\u{1F3AF}",
  shield: "\u{1F6E1}\uFE0F",
};

// [IMPROVEMENT UX-2] War-room quick emoji palette for the composer.
const QUICK_EMOJIS = [
  "\u{1F604}", "\u{1F602}", "\u{1F60E}", "\u{1F929}", "\u{1F914}",
  "\u{1F61F}", "\u{1F624}", "\u{1F621}", "\u{1F6A8}", "\u{2705}",
  "\u{1F44A}", "\u{1F525}", "\u{1F3AF}", "\u{1F6E1}\uFE0F", "\u{2694}\uFE0F",
  "\u{1F680}", "\u{1F44D}", "\u{1F44F}", "\u{1F64F}", "\u{1F4DD}",
];

// [IMPROVEMENT E3] Legacy emotions stored with old labels still render nicely.
const LEGACY_EMOTIONS = {
  "very-positive": { label: "excited", emoji: "\u{1F929}", tone: "positive" },
  positive: { label: "happy", emoji: "\u{1F604}", tone: "positive" },
  neutral: { label: "neutral", emoji: "\u{1F610}", tone: "neutral" },
  negative: { label: "worried", emoji: "\u{1F61F}", tone: "negative" },
  "very-negative": { label: "upset", emoji: "\u{1F622}", tone: "negative" },
};

const EMOJI_ONLY_RE = /^(?:\p{Extended_Pictographic}|\uFE0F|\u200D|\u20E3|\s)+$/u;

function isEmojiOnly(text) {
  return !!text && EMOJI_ONLY_RE.test(text.trim());
}

// [IMPROVEMENT E3] Single helper that normalizes new and old emotion data.
function resolveEmotion(emotion) {
  if (!emotion) return null;
  const legacy = LEGACY_EMOTIONS[emotion.sentiment];
  const label = emotion.label || (legacy ? legacy.label : emotion.sentiment) || "neutral";
  const emoji = emotion.emoji || (legacy ? legacy.emoji : "\u{1F610}");
  const tone = emotion.tone || (legacy ? legacy.tone : "neutral");
  return { label, emoji, tone, score: emotion.score };
}

function sameDay(a, b) {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

// [IMPROVEMENT UX-4] WhatsApp-style day separators.
function formatDayLabel(value) {
  const date = new Date(value || Date.now());
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(date, today)) return "Today";
  if (sameDay(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString([], {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

function formatTime(value) {
  return new Date(value).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

const Chat = () => {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [messages, setMessages] = useState([]);
  const [message, setMessage] = useState("");
  const [file, setFile] = useState(null);
  const [showIntro, setShowIntro] = useState(true);
  const [user, setUser] = useState("Loading...");
  const [currentUser, setCurrentUser] = useState(null);
  const [currentUserId, setCurrentUserId] = useState(null);
  const [onlineUsers, setOnlineUsers] = useState([]);
  const [notificationQueue, setNotificationQueue] = useState([]);
  const socketRef = useRef(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [notifications, setNotifications] = useState(() => {
    const saved = sessionStorage.getItem("notifications");
    return saved !== null ? JSON.parse(saved) : true;
  });
  const [theme, setTheme] = useState(
    () => sessionStorage.getItem("theme") || "dark",
  );

  const [soundEnabled, setSoundEnabled] = useState(() => {
    const saved = sessionStorage.getItem("soundEnabled");
    return saved !== null ? JSON.parse(saved) : true;
  });
  const [autoScroll, setAutoScroll] = useState(() => {
    const saved = sessionStorage.getItem("autoScroll");
    return saved !== null ? JSON.parse(saved) : true;
  });
  const [showEmotions, setShowEmotions] = useState(() => {
    const saved = sessionStorage.getItem("showEmotions");
    return saved !== null ? JSON.parse(saved) : true;
  });
  const [fontSize, setFontSize] = useState(() => {
    const saved = sessionStorage.getItem("fontSize");
    return saved || "medium";
  });
  const [compactMode, setCompactMode] = useState(() => {
    const saved = sessionStorage.getItem("compactMode");
    return saved !== null ? JSON.parse(saved) : false;
  });
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 480);
  // [IMPROVEMENT H4] Visible load/send error states.
  const [loadError, setLoadError] = useState("");
  const [isLoadingMessages, setIsLoadingMessages] = useState(true);
  const [sendError, setSendError] = useState("");
  const [isSending, setIsSending] = useState(false);
  // [IMPROVEMENT UX-3] Refs and state for auto-scroll and jump-to-latest.
  const messagesListRef = useRef(null);
  const inputRef = useRef(null);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  // [IMPROVEMENT UX-7] Emoji picker state for the composer.
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  // [IMPROVEMENT UX-1] Refs so the socket does not reconnect on setting changes.
  const settingsRef = useRef({ notifications, soundEnabled, autoScroll });
  const currentUserIdRef = useRef(null);

  const token = sessionStorage.getItem("token");

  useEffect(() => {
    settingsRef.current = { notifications, soundEnabled, autoScroll };
  }, [notifications, soundEnabled, autoScroll]);

  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);

  const fetchMessages = async () => {
    setIsLoadingMessages(true);
    try {
      const data = await apiRequest("/messages");
      if (!Array.isArray(data)) throw new Error("Unexpected messages response");
      setMessages(data);
      setLoadError("");
    } catch (error) {
      setLoadError(error.message || "Could not load messages.");
    } finally {
      setIsLoadingMessages(false);
    }
  };

  const fetchCurrentUser = async () => {
    try {
      const userData = await apiRequest("/me");
      if (!userData) return;
      setUser(userData.username);
      setCurrentUser(userData);
      setCurrentUserId(userData.id);
    } catch (error) {
      console.error("Error fetching current user:", error);
    }
  };

  const markMessagesAsSeen = async (messageIds) => {
    try {
      await apiRequest("/messages/mark-seen", {
        method: "POST",
        body: { messageIds },
      });
    } catch (error) {
      console.error("Error marking messages as seen:", error);
    }
  };

  const handleProfilePictureUpload = async (file) => {
    try {
      // Validate file size (max 5MB)
      if (file.size > 5 * 1024 * 1024) {
        alert("File size must be less than 5MB");
        return;
      }

      // Validate file type
      if (!file.type.startsWith("image/")) {
        alert("Please select an image file");
        return;
      }

      const formData = new FormData();
      formData.append("profilePicture", file);

      const data = await apiRequest("/profile-picture", {
        method: "POST",
        body: formData,
      });

      if (data && data.user) {
        setCurrentUser(data.user);
        fetchMessages(); // Refresh messages to update profile pictures
        alert("Profile picture updated successfully!");
      } else {
        alert("Failed to upload profile picture");
      }
    } catch (error) {
      alert(error.message || "Failed to upload profile picture");
    }
  };
  const sendMessage = async () => {
    if ((!message.trim() && !file) || isSending) return;
    setIsSending(true);
    setSendError("");
    try {
      const formData = new FormData();

      formData.append("message", message);
      if (file) formData.append("file", file);

      await apiRequest("/messages", {
        method: "POST",
        body: formData,
      });
      setMessage("");
      setFile(null);
    } catch (error) {
      // [IMPROVEMENT H4] Keep the draft and file when send fails.
      setSendError(error.message || "Could not send message.");
    } finally {
      setIsSending(false);
    }
  };
  // [IMPROVEMENT UX-8] Enter sends, Shift+Enter keeps a new line.
  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleLogout = () => {
    logout(navigate);
  };

  const handleThemeChange = (newTheme) => {
    setTheme(newTheme);
    sessionStorage.setItem("theme", newTheme);
    document.body.setAttribute("data-theme", newTheme);
  };

  const handleNotificationToggle = (value) => {
    setNotifications(value);
    sessionStorage.setItem("notifications", JSON.stringify(value));
  };

  const handleSoundToggle = (value) => {
    setSoundEnabled(value);
    sessionStorage.setItem("soundEnabled", JSON.stringify(value));
  };

  const handleAutoScrollToggle = (value) => {
    setAutoScroll(value);
    sessionStorage.setItem("autoScroll", JSON.stringify(value));
  };

  const handleEmotionsToggle = (value) => {
    setShowEmotions(value);
    sessionStorage.setItem("showEmotions", JSON.stringify(value));
  };

  const handleFontSizeChange = (size) => {
    setFontSize(size);
    sessionStorage.setItem("fontSize", size);
    document.body.setAttribute("data-font-size", size);
  };

  const handleCompactModeToggle = (value) => {
    setCompactMode(value);
    sessionStorage.setItem("compactMode", JSON.stringify(value));
    document.body.classList.toggle("compact-mode", value);
  };

  useEffect(() => {
    document.body.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.body.setAttribute("data-font-size", fontSize);
  }, [fontSize]);

  useEffect(() => {
    document.body.classList.toggle("compact-mode", compactMode);
  }, [compactMode]);

  // [IMPROVEMENT UX-1] Socket now connects once per token. Handlers read live
  // settings and user id from refs, so toggles and profile load do not reconnect.
  useEffect(() => {
    fetchCurrentUser();
    fetchMessages();

    socketRef.current = io(API_URL);

    socketRef.current.emit("authenticate", token);

    socketRef.current.on("newMessage", (message) => {
      setMessages((prev) => [...prev, message]);
    });

    // [IMPROVEMENT H10] Deduplicate seen receipts.
    socketRef.current.on("messages-seen", ({ userId, messageIds }) => {
      setMessages((prev) =>
        prev.map((msg) => {
          if (!messageIds.includes(msg._id)) return msg;
          if (msg.userId === userId) return msg;
          const seenBy = msg.seenBy || [];
          if (seenBy.includes(userId)) return msg;
          const nextSeenBy = [...seenBy, userId];
          return {
            ...msg,
            seenBy: nextSeenBy,
            seenCount: nextSeenBy.length,
          };
        }),
      );
    });

    socketRef.current.on("notification", (notification) => {
      if (settingsRef.current.notifications) {
        const isOwnMessage =
          notification.senderId === currentUserIdRef.current;
        const enhancedNotification = {
          ...notification,
          isOwnMessage,
          message: isOwnMessage ? "You sent a message" : notification.message,
        };

        setNotificationQueue((prev) => [...prev, enhancedNotification]);

        // Play WhatsApp-like notification sound
        if (settingsRef.current.soundEnabled && !isOwnMessage) {
          const audio = new Audio(
            "data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbq2EcBj+a2/LDciUFLIHO8tiJNwgZaLvt559NEAxQp+PwtmMcBjiR1/LMeSwFJHfH8N2QQAoUXrTp66hVFApGn+DyvmwhBSuBzvLYiTcIGWi77eefTRAMUKfj8LZjHAY4ktfyzHksBSR3x/DdkEAKFF606+uoVRQKRp/g8r5sIQUrgc7y2Ik3CBlou+3nn00QDFCn4/C2YxwGOJLX8sx5LAUkd8fw3ZBAC",
          );
          audio.volume = 0.5;
          audio.play().catch((e) => console.log("Audio play failed:", e));
        }

        // Auto remove notification after 8 seconds (WhatsApp-like duration)
        setTimeout(() => {
          setNotificationQueue((prev) =>
            prev.filter((n) => n !== enhancedNotification),
          );
        }, 8000);
      }
    }); // Listen for online users updates
    socketRef.current.on("userCountUpdate", (data) => {
      setOnlineUsers(data.onlineUsers);
    });

    // Handle authentication errors
    socketRef.current.on("authError", (error) => {
      console.error("Socket auth error:", error);
    });

    // Cleanup on unmount
    return () => {
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
    };
  }, [token]);

  useEffect(() => {
    const timer = setTimeout(() => setShowIntro(false), 2500);
    return () => clearTimeout(timer);
  }, []);

  // Handle mobile viewport changes
  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth <= 480);
    };

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // [IMPROVEMENT UX-3] Auto-scroll and jump-to-latest for long strategy threads.
  const scrollToBottom = (behavior = "smooth") => {
    const list = messagesListRef.current;
    if (!list) return;
    list.scrollTo({ top: list.scrollHeight, behavior });
    setShowScrollBtn(false);
  };

  useEffect(() => {
    if (messages.length > 0 && autoScroll) {
      const frame = requestAnimationFrame(() => scrollToBottom("smooth"));
      return () => cancelAnimationFrame(frame);
    }
  }, [messages.length, autoScroll]);

  const handleMessagesScroll = () => {
    const list = messagesListRef.current;
    if (!list) return;
    const distance = list.scrollHeight - list.scrollTop - list.clientHeight;
    setShowScrollBtn(distance > 120);
  };

  // [IMPROVEMENT UX-6] Room mood: top emotion among recent messages.
  const roomMood = useMemo(() => {
    if (!showEmotions) return null;
    const counts = {};
    messages.slice(-30).forEach((msg) => {
      const emotion = resolveEmotion(msg.emotion);
      if (!emotion) return;
      if (!counts[emotion.label]) {
        counts[emotion.label] = { ...emotion, count: 0 };
      }
      counts[emotion.label].count += 1;
    });
    return Object.values(counts).sort((a, b) => b.count - a.count)[0] || null;
  }, [messages, showEmotions]);

  // [IMPROVEMENT UX-7] Insert a quick emoji into the message input.
  const insertEmoji = (emoji) => {
    setMessage((prev) => `${prev}${emoji}`);
    setShowEmojiPicker(false);
    inputRef.current?.focus();
  };

  // Mark unread messages as seen when they're visible
  useEffect(() => {
    if (messages.length > 0 && currentUserId) {
                const unseenMessages = messages.filter(
            (msg) =>
              msg._id && // Has valid ID
              msg.userId && // Has userId
              msg.userId !== currentUserId && // Not sent by me
              !msg.seenByCurrentUser && // Not seen by me yet
              !(msg.seenBy || []).includes(currentUserId), // Not already recorded
          );

          if (unseenMessages.length > 0) {
            const unseenIds = unseenMessages
              .map((msg) => msg._id)
              .filter((id) => id);
            if (unseenIds.length > 0) {
              markMessagesAsSeen(unseenIds);

              // Update local state immediately
              setMessages((prev) =>
                prev.map((msg) => {
                  if (!unseenIds.includes(msg._id)) return msg;
                  const seenBy = msg.seenBy || [];
                  const nextSeenBy = seenBy.includes(currentUserId)
                    ? seenBy
                    : [...seenBy, currentUserId];
                  return {
                    ...msg,
                    seenByCurrentUser: true,
                    seenBy: nextSeenBy,
                    seenCount: nextSeenBy.length,
                  };
                }),
              );
            }
          }
    }
  }, [messages.length, currentUserId]);

  // Refresh user data when profile is opened
  useEffect(() => {
    if (showProfile) {
      fetchCurrentUser();
    }
  }, [showProfile]);

  return (
    <div className="container">
      {showIntro && (
        <div className="intro-overlay">
          <img src="/animeGirl.gif" alt="Waving Anime" className="intro-gif" />
          <h2 className="intro-text">
            {isMobile ? `Welcome, ${user.split(" ")[0]}!` : `Welcome, ${user}!`}
          </h2>
        </div>
      )}

      <div className="notifications-container">
        {notificationQueue.map((notification, index) => (
          <div
            key={index}
            className={`notification-toast ${notification.isOwnMessage ? "own-message" : ""}`}
          >
            <div className="notification-avatar">
              {notification.profilePicture ? (
                <img
                  src={notification.profilePicture}
                  alt={notification.user}
                />
              ) : (
                <div className="notification-avatar-placeholder">
                  {notification.user.charAt(0).toUpperCase()}
                </div>
              )}
            </div>
            <div className="notification-content">
              <div className="notification-message">{notification.message}</div>
              <div className="notification-time">
                {new Date(notification.timestamp).toLocaleTimeString()}
              </div>
            </div>
            <button
              className="notification-close"
              onClick={() =>
                setNotificationQueue((prev) =>
                  prev.filter((_, i) => i !== index),
                )
              }
            >
              ×
            </button>
          </div>
        ))}
      </div>

      <nav className="navbar">
        <div className="nav-left">
          <div className="logo">ChatRoom</div>
        </div>
        <div className="nav-right">
          <button
            className="nav-button"
            onClick={() => navigate("/home")}
            title="Home"
          >
            <Home size={20} />
          </button>
          <button
            className="nav-button"
            onClick={() => setShowProfile(!showProfile)}
            title="Profile"
          >
            <User size={20} />
          </button>
          <button
            className="nav-button"
            onClick={() => setShowSettings(!showSettings)}
            title="Settings"
          >
            <Settings size={20} />
          </button>
          <button
            className="nav-button logout-button"
            onClick={handleLogout}
            title="Logout"
            style={{ color: "red" }}
          >
            <LogOut size={20} />
          </button>
        </div>
      </nav>

      <div className="main-content">
        {showProfile && (
          <div className="panel">
            <div className="panel-header">
              <h3 className="panel-title">Profile</h3>
              <button
                className="close-button"
                onClick={() => setShowProfile(false)}
              >
                ×
              </button>
            </div>
            <div className="panel-content">
              <div className="form-group">
                <label className="label">Profile Picture</label>
                <div className="profile-picture-section">
                  <div className="current-profile-picture">
                    {currentUser?.profilePicture ? (
                      <img
                        src={`${currentUser.profilePicture}?t=${Date.now()}`}
                        alt="Profile"
                        className="profile-picture-display"
                        key={currentUser.profilePicture}
                      />
                    ) : (
                      <div className="profile-picture-placeholder">
                        {user.charAt(0).toUpperCase()}
                      </div>
                    )}
                  </div>
                  <div className="profile-picture-upload">
                    <input
                      type="file"
                      id="profilePictureInput"
                      accept="image/*"
                      onChange={(e) => {
                        if (e.target.files[0]) {
                          handleProfilePictureUpload(e.target.files[0]);
                        }
                      }}
                      style={{ display: "none" }}
                    />
                    <button
                      className="upload-button"
                      onClick={() =>
                        document.getElementById("profilePictureInput").click()
                      }
                    >
                      Change Picture
                    </button>
                  </div>
                </div>
              </div>

              <div className="form-group">
                <label className="label">Username</label>
                <div className="user-info">
                  <strong>{user}</strong>
                  <p
                    style={{
                      margin: "8px 0",
                      color: "var(--text-secondary)",
                      fontSize: "0.9rem",
                    }}
                  >
                    Your username is set from your account registration
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {showSettings && (
          <div className="panel settings-panel">
            <div className="panel-header">
              <h3 className="panel-title">Settings</h3>
              <button
                className="close-button"
                onClick={() => setShowSettings(false)}
              >
                ×
              </button>
            </div>
            <div className="panel-content">
              {/* Notifications */}
              <div className="setting-section">
                <h4 className="setting-section-title">Notifications</h4>
                <div className="setting-item">
                  <div className="setting-label">
                    <Bell size={18} />
                    <span>Show Notifications</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={notifications}
                      onChange={(e) =>
                        handleNotificationToggle(e.target.checked)
                      }
                    />
                    <span className="slider"></span>
                  </label>
                </div>
                <div className="setting-item">
                  <div className="setting-label">
                    {soundEnabled ? (
                      <Volume2 size={18} />
                    ) : (
                      <VolumeX size={18} />
                    )}
                    <span>Sound Effects</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={soundEnabled}
                      onChange={(e) => handleSoundToggle(e.target.checked)}
                    />
                    <span className="slider"></span>
                  </label>
                </div>
              </div>

              {/* Appearance */}
              <div className="setting-section">
                <h4 className="setting-section-title">Appearance</h4>
                <div className="setting-item">
                  <div className="setting-label">
                    <span>Theme</span>
                  </div>
                  <div className="theme-buttons">
                    <button
                      className={`theme-button ${theme === "light" ? "active" : ""}`}
                      onClick={() => handleThemeChange("light")}
                    >
                      <Sun size={18} />
                    </button>
                    <button
                      className={`theme-button ${theme === "dark" ? "active" : ""}`}
                      onClick={() => handleThemeChange("dark")}
                    >
                      <Moon size={18} />
                    </button>
                    <button
                      className={`theme-button ${theme === "auto" ? "active" : ""}`}
                      onClick={() => handleThemeChange("auto")}
                    >
                      <Monitor size={18} />
                    </button>
                  </div>
                </div>
                <div className="setting-item">
                  <div className="setting-label">
                    <Type size={18} />
                    <span>Font Size</span>
                  </div>
                  <div className="font-size-buttons">
                    <button
                      className={`font-button ${fontSize === "small" ? "active" : ""}`}
                      onClick={() => handleFontSizeChange("small")}
                    >
                      A
                    </button>
                    <button
                      className={`font-button ${fontSize === "medium" ? "active" : ""}`}
                      onClick={() => handleFontSizeChange("medium")}
                    >
                      A
                    </button>
                    <button
                      className={`font-button ${fontSize === "large" ? "active" : ""}`}
                      onClick={() => handleFontSizeChange("large")}
                    >
                      A
                    </button>
                  </div>
                </div>
                <div className="setting-item">
                  <div className="setting-label">
                    <Minimize2 size={18} />
                    <span>Compact Mode</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={compactMode}
                      onChange={(e) =>
                        handleCompactModeToggle(e.target.checked)
                      }
                    />
                    <span className="slider"></span>
                  </label>
                </div>
              </div>

              {/* Chat Features */}
              <div className="setting-section">
                <h4 className="setting-section-title">Chat Features</h4>
                <div className="setting-item">
                  <div className="setting-label">
                    <ArrowDown size={18} />
                    <span>Auto Scroll</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={autoScroll}
                      onChange={(e) => handleAutoScrollToggle(e.target.checked)}
                    />
                    <span className="slider"></span>
                  </label>
                </div>
                <div className="setting-item">
                  <div className="setting-label">
                    <Smile size={18} />
                    <span>Show Emotions</span>
                  </div>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={showEmotions}
                      onChange={(e) => handleEmotionsToggle(e.target.checked)}
                    />
                    <span className="slider"></span>
                  </label>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="chat-container">
          {/* [IMPROVEMENT UX-6] War-room header: room name, online crew, live mood */}
          <div className="messages-header">
            <div className="header-title-group">
              <h2 className="chat-title">
                <span className="war-room-badge">{ICONS.shield}</span> War
                Room
              </h2>
              <span className="chat-subtitle">
                {messages.length} messages in the strategy channel
              </span>
            </div>
            <div className="header-stats">
              <span
                className="online-count"
                title={onlineUsers
                  .map((u) => u.username)
                  .filter(Boolean)
                  .join(", ")}
              >
                <span className="online-dot" />
                {ICONS.users} {onlineUsers.length} online
              </span>
              {roomMood && (
                <span
                  className={`room-mood tone-${roomMood.tone}`}
                  title={`Top room emotion: ${roomMood.label} (${roomMood.count} recent messages)`}
                >
                  {ICONS.mood} {roomMood.emoji} {roomMood.label}
                </span>
              )}
            </div>
          </div>

          {/* [IMPROVEMENT UX-3/UX-4/UX-5] WhatsApp-style thread: day separators,
              grouped bubbles, delivery ticks and emotion chips */}
          <ul
            className="messages-list"
            ref={messagesListRef}
            onScroll={handleMessagesScroll}
          >
            {loadError && (
              <li className="empty-state" role="alert">
                <p>{loadError}</p>
                <button
                  type="button"
                  className="upload-button"
                  onClick={fetchMessages}
                >
                  Retry
                </button>
              </li>
            )}
            {isLoadingMessages && messages.length === 0 && !loadError && (
              <li className="empty-state">
                <p>Loading messages...</p>
              </li>
            )}
            {!isLoadingMessages && !loadError && messages.length === 0 && (
              <li className="empty-state">
                <span className="empty-icon">{ICONS.shield}</span>
                <p>No messages yet.</p>
                <span>
                  Start the strategy. Share a plan, a risk, or a call to action.
                </span>
              </li>
            )}
            {messages.map((msg, i) => {
              const prev = messages[i - 1];
              // [IMPROVEMENT H2] Ownership uses the user ID, not the username.
              const isMy = !!currentUserId && msg.userId === currentUserId;
              const dayChanged =
                !prev ||
                !sameDay(
                  prev.createdAt || Date.now(),
                  msg.createdAt || Date.now(),
                );
              const grouped =
                !!prev &&
                !dayChanged &&
                prev.userId === msg.userId &&
                prev.user === msg.user;
              const emotion = showEmotions ? resolveEmotion(msg.emotion) : null;
              const seen = (msg.seenCount || 1) > 1;
              const seenOthers = Math.max((msg.seenCount || 1) - 1, 0);
              return (
                <Fragment key={msg._id || i}>
                  {dayChanged && (
                    <li className="date-divider">
                      <span>{formatDayLabel(msg.createdAt)}</span>
                    </li>
                  )}
                  <li
                    className={`message-item ${isMy ? "my-message" : "other-message"} ${grouped ? "grouped" : ""}`}
                  >
                    <div
                      className={`msg-avatar ${grouped ? "avatar-hidden" : ""}`}
                    >
                      {msg.userProfilePicture ? (
                        <img
                          src={msg.userProfilePicture}
                          alt={msg.user}
                          className="msg-avatar-image"
                        />
                      ) : (
                        <div className="msg-avatar-placeholder">
                          {msg.user ? msg.user.charAt(0).toUpperCase() : "?"}
                        </div>
                      )}
                    </div>
                    <div className="message-body">
                      {!grouped && (
                        <strong className="message-name">
                          {msg.user || "Unknown"}
                        </strong>
                      )}
                      <div className="message-bubble">
                        {msg.message && (
                          <span
                            className={`message-text ${isEmojiOnly(msg.message) ? "emoji-only" : ""}`}
                          >
                            {msg.message}
                          </span>
                        )}
                        {msg.fileUrl &&
                          (msg.fileUrl.match(/\.(jpg|jpeg|png|gif)$/i) ? (
                            <img
                              src={msg.fileUrl}
                              alt="upload"
                              className="message-image"
                            />
                          ) : (
                            <a
                              href={msg.fileUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="message-file"
                            >
                              {ICONS.attachment} {msg.fileName || "File"}
                            </a>
                          ))}
                        <div className="message-meta">
                          {emotion && (
                            <span
                              className={`emotion-chip tone-${emotion.tone}`}
                              title={`${emotion.label}${
                                emotion.score !== undefined
                                  ? ` (score ${emotion.score})`
                                  : ""
                              }`}
                            >
                              <span className="emotion-emoji">
                                {emotion.emoji}
                              </span>
                              {emotion.label !== "emoji" && (
                                <span className="emotion-label">
                                  {emotion.label}
                                </span>
                              )}
                            </span>
                          )}
                          {msg.createdAt && (
                            <span className="message-time">
                              {formatTime(msg.createdAt)}
                            </span>
                          )}
                          {isMy && (
                            <span
                              className={`seen-indicator ${seen ? "seen" : "sent"}`}
                              title={
                                seenOthers > 0
                                  ? `Seen by ${seenOthers} ${seenOthers === 1 ? "person" : "people"}`
                                  : "Sent"
                              }
                            >
                              {seen ? (
                                <CheckCheck size={15} />
                              ) : (
                                <Check size={15} />
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </li>
                </Fragment>
              );
            })}
          </ul>

          {showScrollBtn && (
            <button
              className="scroll-down-button"
              onClick={() => scrollToBottom("smooth")}
              title="Jump to latest"
              aria-label="Jump to latest message"
            >
              <ArrowDown size={18} />
              <span>New messages</span>
            </button>
          )}

          {/* [IMPROVEMENT UX-7] Composer with quick war-room emoji picker */}
          <div className="input-container">
            {showEmojiPicker && (
              <div
                className="emoji-picker"
                role="dialog"
                aria-label="Quick emojis"
              >
                <div className="emoji-picker-header">
                  <span>War Room Emojis</span>
                  <button
                    type="button"
                    className="emoji-close"
                    onClick={() => setShowEmojiPicker(false)}
                    aria-label="Close emoji picker"
                  >
                    ×
                  </button>
                </div>
                <div className="emoji-grid">
                  {QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="emoji-option"
                      onClick={() => insertEmoji(emoji)}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {file && (
              <div className="file-preview">
                <span className="file-name">
                  {ICONS.attachment} {file.name}
                </span>
                <button
                  className="remove-file"
                  onClick={() => setFile(null)}
                  title="Remove file"
                >
                  ×
                </button>
              </div>
            )}
            {sendError && (
              <div className="send-error" role="alert">
                {sendError}
              </div>
            )}
            <div className="input-row">
              <button
                type="button"
                className={`emoji-button ${showEmojiPicker ? "active" : ""}`}
                onClick={() => setShowEmojiPicker((v) => !v)}
                title="Emojis"
                aria-label="Open emoji picker"
              >
                <Smile size={18} />
              </button>
              <label className="file-label" title="Attach file">
                <Paperclip size={18} />
                <input
                  type="file"
                  className="file-input"
                  onChange={(e) => setFile(e.target.files[0])}
                />
              </label>
              <input
                ref={inputRef}
                type="text"
                className="message-input"
                placeholder={
                  file ? "Add a message (optional)..." : "Send a strategy..."
                }
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={handleKeyDown}
              />
              <button
                className="send-button"
                onClick={sendMessage}
                disabled={(!message.trim() && !file) || isSending}
                title="Send"
                aria-label="Send message"
              >
                <Send size={18} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Chat;
