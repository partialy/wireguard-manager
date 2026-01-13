// auth.js
import basicAuth from "basic-auth";

const USERNAME = "partialy";
const PASSWORD = "partialypartialy";

export function basicAuthMiddleware(req, res, next) {
  const user = basicAuth(req);

  if (!user || user.name !== USERNAME || user.pass !== PASSWORD) {
    res.set("WWW-Authenticate", 'Basic realm="Restricted Area"');
    return res.status(401).send("Access denied");
  }

  next();
}
