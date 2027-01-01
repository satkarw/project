-- Allow 'mention' notification type (matches src/components/PostComposer.tsx & src/app/notifications/page.tsx)
alter table public.notifications
  drop constraint if exists notifications_type_check;

alter table public.notifications
  add constraint notifications_type_check
  check (type in ('like', 'reply', 'follow', 'message', 'repost', 'mention'));
