-- Live knowledge for AI chat agents: Google Sheets / Docs, Drive or Dropbox files and web pages,
-- read again on a schedule so the agent always answers from the latest version.
CREATE TABLE IF NOT EXISTS kb_sources (
    id              INT AUTO_INCREMENT PRIMARY KEY,
    client_id       INT           NOT NULL,
    flow_id         INT           NOT NULL,
    url             VARCHAR(1000) NOT NULL,
    kind            VARCHAR(8)    NOT NULL,                 -- sheet | doc | file | page
    title           VARCHAR(160)  NOT NULL DEFAULT '',
    refresh_minutes INT           NOT NULL DEFAULT 60,
    content         MEDIUMTEXT    NULL,
    content_hash    CHAR(40)      NULL,
    chars           INT           NOT NULL DEFAULT 0,
    `rows`          INT           NOT NULL DEFAULT 0,
    fetched_at      DATETIME      NULL,                     -- last attempt
    changed_at      DATETIME      NULL,                     -- last time the content really changed
    last_error      VARCHAR(500)  NULL,
    created_at      DATETIME      NOT NULL,
    KEY idx_kb_flow (flow_id),
    KEY idx_kb_due (fetched_at),
    CONSTRAINT fk_kb_client FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
