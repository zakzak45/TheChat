import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Camera, Check, X } from "lucide-react";
import { apiRequest } from "./api/client.js";

// [PROFILE] WhatsApp-style profile view.
// Own profile: change photo, edit name and about.
// Another user: read-only contact info.
const DEFAULT_ABOUT = "Hey there! I am using ChatRoom.";
const MAX_ABOUT = 139;
const MAX_NAME = 30;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

function formatJoined(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString([], {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

export default function ProfilePanel({ userId, onClose, onUserUpdated }) {
  const isOwn = !userId;
  const [profile, setProfile] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isEditing, setIsEditing] = useState(false);
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const photoInputRef = useRef(null);

  const loadProfile = async () => {
    setIsLoading(true);
    setError("");
    try {
      const data = isOwn
        ? await apiRequest("/me")
        : await apiRequest(`/users/${userId}/profile`);
      if (!data) throw new Error("Profile not found");
      setProfile(data);
      setName(data.username || "");
      setAbout(data.about || "");
    } catch (err) {
      setError(err.message || "Could not load this profile.");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadProfile();
    setIsEditing(false);
    setNotice("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOwn, userId]);

  const handlePhotoChange = async (event) => {
    const picked = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!picked) return;

    if (!picked.type.startsWith("image/")) {
      setNotice("Choose an image file.");
      return;
    }
    if (picked.size > MAX_PHOTO_BYTES) {
      setNotice("The photo must be 5 MB or smaller.");
      return;
    }

    setIsSaving(true);
    setNotice("");
    try {
      const formData = new FormData();
      formData.append("profilePicture", picked);
      const data = await apiRequest("/profile-picture", {
        method: "POST",
        body: formData,
      });
      if (data && data.user) {
        setProfile(data.user);
        if (onUserUpdated) onUserUpdated(data.user);
        setNotice("Profile photo updated.");
      } else {
        setNotice("Could not update the photo.");
      }
    } catch (err) {
      setNotice(err.message || "Could not update the photo.");
    } finally {
      setIsSaving(false);
    }
  };

  const startEditing = () => {
    setName((profile && profile.username) || "");
    setAbout((profile && profile.about) || "");
    setNotice("");
    setIsEditing(true);
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    const cleanAbout = about.trim();
    if (cleanName.length < 2) {
      setNotice("Name must be at least 2 characters.");
      return;
    }
    if (cleanName.length > MAX_NAME) {
      setNotice(`Name must be at most ${MAX_NAME} characters.`);
      return;
    }
    if (cleanAbout.length > MAX_ABOUT) {
      setNotice(`About must be at most ${MAX_ABOUT} characters.`);
      return;
    }

    setIsSaving(true);
    setNotice("");
    try {
      const data = await apiRequest("/profile", {
        method: "POST",
        body: { username: cleanName, about: cleanAbout },
      });
      const updated = (data && data.user) || null;
      if (updated) {
        setProfile(updated);
        if (onUserUpdated) onUserUpdated(updated);
      }
      setIsEditing(false);
      setNotice("Profile updated.");
    } catch (err) {
      setNotice(err.message || "Could not save your profile.");
    } finally {
      setIsSaving(false);
    }
  };

  const displayName = (profile && profile.username) || "";
  const displayAbout = (profile && profile.about) || DEFAULT_ABOUT;
  const joinedAt = profile && (profile.joinedAt || profile.createdAt);
  const online = !!(profile && !isOwn && profile.online);

  return (
    <section
      className="profile-view"
      role="dialog"
      aria-modal="true"
      aria-label={isOwn ? "My profile" : "Contact info"}
    >
      <header className="profile-view-header">
        <button
          type="button"
          className="profile-back"
          onClick={onClose}
          aria-label="Close profile"
        >
          <ArrowLeft size={20} />
        </button>
        <h2 className="profile-view-title">
          {isEditing ? "Edit profile" : isOwn ? "Profile" : "Contact info"}
        </h2>
        {isOwn && !isEditing && (
          <button
            type="button"
            className="profile-action"
            onClick={startEditing}
            disabled={isLoading || !profile}
          >
            Edit
          </button>
        )}
        {isOwn && isEditing && (
          <button
            type="button"
            className="profile-action"
            onClick={handleSave}
            disabled={isSaving}
          >
            {isSaving ? "Saving..." : "Save"}
          </button>
        )}
      </header>

      <div className="profile-view-body">
        {isLoading && <p className="profile-loading">Loading profile...</p>}

        {!isLoading && error && (
          <div className="profile-error" role="alert">
            <p>{error}</p>
            <button
              type="button"
              className="upload-button"
              onClick={loadProfile}
            >
              Try again
            </button>
          </div>
        )}

        {!isLoading && !error && profile && (
          <>
            <div className="profile-hero">
              <div className="profile-avatar-wrap">
                {profile.profilePicture ? (
                  <img
                    className="profile-avatar"
                    src={profile.profilePicture}
                    alt={displayName}
                  />
                ) : (
                  <div className="profile-avatar profile-avatar-placeholder">
                    {(displayName || "?").charAt(0).toUpperCase()}
                  </div>
                )}
                {isOwn && (
                  <>
                    <button
                      type="button"
                      className="profile-camera"
                      onClick={() => photoInputRef.current?.click()}
                      aria-label="Change profile photo"
                      disabled={isSaving}
                    >
                      <Camera size={18} />
                    </button>
                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/*"
                      className="file-input"
                      onChange={handlePhotoChange}
                    />
                  </>
                )}
              </div>

              {isEditing ? (
                <div className="profile-edit-form">
                  <label className="profile-field">
                    <span>Name</span>
                    <input
                      className="profile-input"
                      value={name}
                      maxLength={MAX_NAME}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your name"
                    />
                    <span className="profile-counter">
                      {name.length}/{MAX_NAME}
                    </span>
                  </label>
                  <label className="profile-field">
                    <span>About</span>
                    <textarea
                      className="profile-input profile-textarea"
                      rows={3}
                      value={about}
                      maxLength={MAX_ABOUT}
                      onChange={(e) => setAbout(e.target.value)}
                      placeholder={DEFAULT_ABOUT}
                    />
                    <span className="profile-counter">
                      {about.length}/{MAX_ABOUT}
                    </span>
                  </label>
                  <div className="profile-edit-actions">
                    <button
                      type="button"
                      className="profile-btn primary"
                      onClick={handleSave}
                      disabled={isSaving || name.trim().length < 2}
                    >
                      <Check size={16} />
                      {isSaving ? "Saving..." : "Save"}
                    </button>
                    <button
                      type="button"
                      className="profile-btn"
                      onClick={() => setIsEditing(false)}
                      disabled={isSaving}
                    >
                      <X size={16} />
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <h3 className="profile-display-name">{displayName}</h3>
                  <p className="profile-display-about">{displayAbout}</p>
                  {online && (
                    <span className="profile-online">
                      <span className="online-dot" />
                      online
                    </span>
                  )}
                </>
              )}
            </div>

            {notice && (
              <p className="profile-notice" role="status">
                {notice}
              </p>
            )}

            {!isEditing && (
              <div className="profile-info">
                <div className="profile-row">
                  <span className="profile-row-label">About</span>
                  <span className="profile-row-value">{displayAbout}</span>
                </div>
                <div className="profile-row">
                  <span className="profile-row-label">Username</span>
                  <span className="profile-row-value">@{displayName}</span>
                </div>
                {isOwn && profile.email && (
                  <div className="profile-row">
                    <span className="profile-row-label">Email</span>
                    <span className="profile-row-value">{profile.email}</span>
                  </div>
                )}
                {joinedAt && (
                  <div className="profile-row">
                    <span className="profile-row-label">Joined</span>
                    <span className="profile-row-value">
                      {formatJoined(joinedAt)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
