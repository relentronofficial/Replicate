-- The reference judge (style-judge@2) now counts big keyword titles as captions; v1 marked such
-- references as having no captions. Judge every stored reference again on its next use.
UPDATE "style_dnas" SET "judged" = false;
