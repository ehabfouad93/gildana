-- WhatsApp link tracking: a click on a landing page's WhatsApp button, with the UTMs the visitor
-- came with. The message they then send carries the click's short ref, which ties the two together.
CREATE TABLE IF NOT EXISTS wa_clicks (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    client_id     INT           NOT NULL,
    token         VARCHAR(12)   NOT NULL,
    to_phone      VARCHAR(20)   NULL,
    utm_source    VARCHAR(150)  NULL,
    utm_medium    VARCHAR(150)  NULL,
    utm_campaign  VARCHAR(150)  NULL,
    utm_content   VARCHAR(150)  NULL,
    utm_term      VARCHAR(150)  NULL,
    gclid         VARCHAR(150)  NULL,
    fbclid        VARCHAR(150)  NULL,
    page_url      VARCHAR(300)  NULL,
    referrer      VARCHAR(300)  NULL,
    ip_hash       CHAR(16)      NULL,
    contact_id    INT           NULL,
    matched_at    DATETIME      NULL,
    created_at    DATETIME      NOT NULL,
    UNIQUE KEY uq_wa_click_token (token),
    KEY idx_wa_click_client (client_id, created_at),
    KEY idx_wa_click_contact (contact_id)
);
