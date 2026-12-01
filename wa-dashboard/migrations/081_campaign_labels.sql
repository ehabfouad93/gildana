-- Campaign labels for Meta leads: which ad a comment or message came from, the label it gives
-- the lead, and the private reply each campaign sends to people who comment on its ads.

-- The ad's ad set and the post / Instagram media it runs as, so a comment (which names only the
-- post) can be traced back to its ad.
ALTER TABLE meta_ad_map
    ADD COLUMN IF NOT EXISTS adset_id    VARCHAR(40)  NULL AFTER campaign_name,
    ADD COLUMN IF NOT EXISTS adset_name  VARCHAR(190) NULL AFTER adset_id,
    ADD COLUMN IF NOT EXISTS post_id     VARCHAR(80)  NULL AFTER ad_name,
    ADD COLUMN IF NOT EXISTS ig_media_id VARCHAR(40)  NULL AFTER post_id,
    ADD COLUMN IF NOT EXISTS ad_status   VARCHAR(24)  NULL AFTER ig_media_id;
CREATE INDEX IF NOT EXISTS idx_ad_map_post ON meta_ad_map (client_id, post_id);
CREATE INDEX IF NOT EXISTS idx_ad_map_media ON meta_ad_map (client_id, ig_media_id);

-- Per campaign: its label, and what to send people who comment on its ads.
CREATE TABLE IF NOT EXISTS meta_campaign_settings (
    client_id         INT          NOT NULL,
    campaign_id       VARCHAR(40)  NOT NULL,
    campaign_name     VARCHAR(190) NULL,
    label             VARCHAR(60)  NULL,        -- NULL = the campaign name
    reply_text        TEXT         NULL,        -- private reply to a comment on its ads
    public_reply_text TEXT         NULL,        -- optional public reply under the comment
    auto_reply        TINYINT(1)   NOT NULL DEFAULT 0,
    updated_at        DATETIME     NOT NULL,
    PRIMARY KEY (client_id, campaign_id),
    CONSTRAINT fk_mcs_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every way a person came from an ad: one row per person + campaign + kind (comment / message /
-- ctwa / ref). The first row is their first source; later ones add a label, never replace it.
CREATE TABLE IF NOT EXISTS contact_sources (
    id          BIGINT AUTO_INCREMENT PRIMARY KEY,
    client_id   INT          NOT NULL,
    contact_id  INT          NOT NULL,
    kind        VARCHAR(12)  NOT NULL,
    platform    VARCHAR(16)  NULL,
    campaign_id VARCHAR(40)  NOT NULL DEFAULT '',     -- '' = organic / unmapped, or an m.me ref
    adset_id    VARCHAR(40)  NULL,
    ad_id       VARCHAR(40)  NULL,
    label       VARCHAR(80)  NULL,
    ref         VARCHAR(120) NULL,
    comment_id  VARCHAR(80)  NULL,
    created_at  DATETIME     NOT NULL,
    UNIQUE KEY uq_contact_source (contact_id, campaign_id, kind, ref),
    KEY idx_sources_report (client_id, created_at),
    KEY idx_sources_campaign (client_id, campaign_id),
    CONSTRAINT fk_cs_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
    CONSTRAINT fk_cs_contact FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Meta's own inbox labels (Messenger), made once per Page and name.
CREATE TABLE IF NOT EXISTS meta_inbox_labels (
    client_id  INT          NOT NULL,
    page_id    VARCHAR(40)  NOT NULL,
    label      VARCHAR(80)  NOT NULL,
    label_id   VARCHAR(40)  NOT NULL,
    created_at DATETIME     NOT NULL,
    PRIMARY KEY (client_id, page_id, label)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
