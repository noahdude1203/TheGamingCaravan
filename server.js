const express = require('express');
const expresshbs = require('express-handlebars');

const app = express();
const port = process.env.PORT || 4005;

// Enable CORS for all routes
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', 'http://localhost:4005'); // Replace with your actual client origin
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type');

    // Allow credentials (cookies, authorization headers, etc.)
    res.header('Access-Control-Allow-Credentials', 'true');

    if (req.method === 'OPTIONS') {
        // Respond to preflight request
        res.sendStatus(200);
    } else {
        next(); 
    }
});

//cors policy?
app.use(function(req, res, next) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Credentials', true);
  next();
});


app.engine('handlebars', expresshbs.engine({
    defaultLayout: "main"
}));

app.set('view engine', 'handlebars')

app.get('/', function (req, res) {
    res.status(200).render('home', {
      pageTitle: "The Gaming Caravan: Home"
    })
});

app.get('*', function (req, res) {
  res.status(404).render('404',{
    pageTitle: "Page Request Error"
  })
});

app.use(express.static('public'));

app.listen(port, function () {
  console.log("== Server is listening on port", port);
});