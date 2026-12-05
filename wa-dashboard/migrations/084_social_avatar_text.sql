-- Instagram / Messenger profile-picture links can be far longer than 600 characters
-- (signed CDN addresses); a long one made saving the person fail, so nothing arrived.
ALTER TABLE contacts MODIFY COLUMN social_avatar TEXT NULL;
