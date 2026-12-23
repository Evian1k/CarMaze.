-- Test cluster only. The login credential is set separately by CI.
CREATE ROLE catalogue_reader LOGIN;
GRANT SELECT ON "ProductCategory" TO catalogue_reader;
