export interface Profile {
  id: string;
  ghost_name: string;
  bio: string;
  avatar_url: string | null;
  created_at: string;
}

export interface FeedPost {
  id: string;
  body: string;
  image_url: string | null;
  is_anonymous: boolean;
  parent_id: string | null;
  created_at: string;
  author_id: string | null;
  author_ghost_name: string;
  author_avatar_url: string | null;
  is_owner: boolean;
  like_count: number;
  reply_count: number;
  liked_by_me: boolean;
}

export interface DirectMessage {
  id: string;
  sender_id: string;
  recipient_id: string;
  body: string;
  image_url: string | null;
  created_at: string;
}

export interface AppNotification {
  id: string;
  user_id: string;
  actor_id: string | null;
  type: "like" | "reply" | "follow" | "message";
  post_id: string | null;
  read: boolean;
  created_at: string;
  actor?: {
    ghost_name: string;
    avatar_url: string | null;
  } | null;
}
