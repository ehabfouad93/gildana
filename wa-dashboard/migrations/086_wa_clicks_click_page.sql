-- WhatsApp link tracking: the page the button was tapped on (page_url stays the page the ad led to).
ALTER TABLE wa_clicks ADD COLUMN click_page VARCHAR(300) NULL AFTER page_url;
