-- Email campaigns: each account sends through its own SMTP server; emails are designed in a
-- block / simple / HTML editor; opens, clicks, bounces and unsubscribes are tracked.

ALTER TABLE clients
    ADD COLUMN IF NOT EXISTS smtp_host       VARCHAR(190) NULL,
    ADD COLUMN IF NOT EXISTS smtp_port       INT          NULL,
    ADD COLUMN IF NOT EXISTS smtp_secure     VARCHAR(8)   NULL,          -- tls (STARTTLS) | ssl | none
    ADD COLUMN IF NOT EXISTS smtp_user       VARCHAR(190) NULL,
    ADD COLUMN IF NOT EXISTS smtp_pass_enc   TEXT         NULL,
    ADD COLUMN IF NOT EXISTS email_from      VARCHAR(190) NULL,
    ADD COLUMN IF NOT EXISTS email_from_name VARCHAR(120) NULL,
    ADD COLUMN IF NOT EXISTS email_reply_to  VARCHAR(190) NULL,
    ADD COLUMN IF NOT EXISTS email_daily_cap INT          NULL,          -- NULL = no cap of our own
    ADD COLUMN IF NOT EXISTS email_address   TEXT         NULL;          -- postal address for the footer (anti-spam laws)

-- A person's email can bounce or be unsubscribed; neither is mailed again.
ALTER TABLE contacts
    ADD COLUMN IF NOT EXISTS email_status VARCHAR(12) NULL,              -- NULL ok | bounced | unsub | complained
    ADD COLUMN IF NOT EXISTS email_status_at DATETIME NULL;

CREATE TABLE IF NOT EXISTS email_templates (
    id          INT AUTO_INCREMENT PRIMARY KEY,
    client_id   INT          NOT NULL,
    name        VARCHAR(160) NOT NULL,
    subject     VARCHAR(255) NOT NULL DEFAULT '',
    preheader   VARCHAR(255) NULL,
    mode        VARCHAR(8)   NOT NULL DEFAULT 'blocks',   -- blocks | html
    blocks      MEDIUMTEXT   NULL,                        -- JSON list of blocks (blocks mode)
    html        MEDIUMTEXT   NULL,                        -- pasted HTML (html mode)
    created_at  DATETIME     NOT NULL,
    updated_at  DATETIME     NOT NULL,
    KEY idx_et_client (client_id),
    CONSTRAINT fk_et_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- An email campaign is a campaigns row with channel='email'; its message is fixed at creation.
ALTER TABLE campaigns
    ADD COLUMN IF NOT EXISTS email_subject     VARCHAR(255) NULL,
    ADD COLUMN IF NOT EXISTS email_preheader   VARCHAR(255) NULL,
    ADD COLUMN IF NOT EXISTS email_html        MEDIUMTEXT   NULL,
    ADD COLUMN IF NOT EXISTS email_template_id INT          NULL;

-- Per recipient: the address (recipient_ext), a token for the pixel / links / unsubscribe, clicks.
ALTER TABLE campaign_messages
    ADD COLUMN IF NOT EXISTS track_token VARCHAR(40) NULL,
    ADD COLUMN IF NOT EXISTS clicked_at  DATETIME    NULL,
    ADD COLUMN IF NOT EXISTS click_count INT         NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS unsub_at    DATETIME    NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_cm_track ON campaign_messages (track_token);

CREATE TABLE IF NOT EXISTS email_clicks (
    id          BIGINT AUTO_INCREMENT PRIMARY KEY,
    message_id  BIGINT       NOT NULL,
    campaign_id INT          NOT NULL,
    url         VARCHAR(1000) NOT NULL,
    created_at  DATETIME     NOT NULL,
    KEY idx_ec_campaign (campaign_id, url(120))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
