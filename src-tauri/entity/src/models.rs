use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2ScopeMeta {
    pub id: i32,
    pub deployment_key: String,
    pub account_id: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2KvMeta {
    pub key: String,
    pub value: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2RoomRecord {
    pub room_id: String,
    pub room_type: String,
    #[serde(default)]
    pub parent_room_id: Option<String>,
    #[serde(default)]
    pub parent_room_type: Option<String>,
    #[serde(default)]
    pub creator_id: Option<String>,
    #[serde(default)]
    pub last_mention_seq: Option<String>,
    pub name: String,
    pub avatar_url: Option<String>,
    pub peer_user_id: Option<String>,
    pub owner_id: Option<String>,
    pub member_epoch: String,
    pub membership_version: String,
    #[serde(default)]
    pub join_after_seq: Option<String>,
    pub pinned: bool,
    pub muted: bool,
    pub room_last_seq: String,
    pub server_unread_count: i64,
    pub preview_json: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2MessageRecord {
    pub room_id: String,
    pub message_id: String,
    pub seq: String,
    pub sender_id: String,
    pub sender_type: String,
    pub kind: String,
    pub body_json: String,
    pub mentions_json: Option<String>,
    pub in_reply_to: Option<String>,
    pub client_message_id: Option<String>,
    pub committed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2OutboxRecord {
    pub client_message_id: String,
    pub room_id: String,
    pub member_epoch: String,
    pub kind: String,
    pub body_json: String,
    pub mentions_json: Option<String>,
    pub in_reply_to: Option<String>,
    pub status: String,
    pub error_code: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2ContactRecord {
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub account_type: String,
    pub remark: Option<String>,
    pub blocked: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2ReadPositionRecord {
    pub room_id: String,
    pub read_seq: String,
    pub member_epoch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V2AttachmentRecord {
    pub attachment_id: String,
    pub room_id: String,
    pub file_name: String,
    pub content_type: String,
    pub byte_size: i64,
    pub sha256: Option<String>,
    pub local_path_or_key: Option<String>,
    pub cached_locally: bool,
    pub expires_at: Option<String>,
    pub downloaded_at: i64,
}
