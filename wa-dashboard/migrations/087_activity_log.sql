-- Who did what in an account: every change a user makes (a form sent), plus sign-ins.
-- Written by includes/activity.php; read on Settings → Activity log and Admin → Activity.
CREATE TABLE IF NOT EXISTS activity_log (
    id           BIGINT       NOT NULL AUTO_INCREMENT,
    client_id    INT          NULL,                 -- NULL: platform admin pages / failed sign-ins with no account
    user_id      INT          NULL,
    user_email   VARCHAR(190) NULL,                 -- kept as written, so the row still reads after the user is removed
    as_admin     TINYINT(1)   NOT NULL DEFAULT 0,   -- a platform admin working inside the account
    page         VARCHAR(64)  NOT NULL,             -- qualifier_edit.php
    action       VARCHAR(64)  NOT NULL DEFAULT '',  -- send_now
    target_type  VARCHAR(32)  NULL,                 -- qualifier | automation | campaign | template | list | contact | user …
    target_id    BIGINT       NULL,
    target_name  VARCHAR(190) NULL,
    detail       TEXT         NULL,                 -- the fields sent (secrets left out), shortened
    result       VARCHAR(500) NULL,                 -- the message the page showed back ("Sent now: 5 new …")
    ok           TINYINT(1)   NOT NULL DEFAULT 1,
    ip           VARCHAR(45)  NULL,
    repeats      INT          NOT NULL DEFAULT 1,   -- the same action again within two minutes (autosave) folds into one row
    created_at   DATETIME     NOT NULL,
    last_at      DATETIME     NOT NULL,
    PRIMARY KEY (id),
    KEY idx_act_client (client_id, id),
    KEY idx_act_user (user_id, id),
    KEY idx_act_target (client_id, target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
