export interface Profile {
  id: string;
  ghost_name: string;
  bio: string;
  avatar_url: string | null;
  banner_url?: string | null;
  pinned_post_id?: string | null;
  created_at: string;
}

export interface FeedPost {
  id: string;
  body: string;
  image_url: string | null;
  is_anonymous: boolean;
  parent_id: string | null;
  created_at: string;
  edited_at?: string | null;
  author_id: string | null;
  author_ghost_name: string;
  author_avatar_url: string | null;
  is_owner: boolean;
  like_count: number;
  reply_count: number;
  repost_count?: number;
  liked_by_me: boolean;
  reposted_by_me?: boolean;
  bookmarked_by_me?: boolean;
}

export interface DirectMessage {
  id: string;
  sender_id: string;
  recipient_id: string;
  body: string;
  image_url: string | null;
  reply_to_id?: string | null;
  created_at: string;
}

export interface MessageReaction {
  message_id: string;
  user_id: string;
  emoji: string;
}

export interface AppNotification {
  id: string;
  user_id: string;
  actor_id: string | null;
  type: "like" | "reply" | "follow" | "message" | "repost" | "mention";
  post_id: string | null;
  read: boolean;
  created_at: string;
  actor?: {
    ghost_name: string;
    avatar_url: string | null;
  } | null;
}
