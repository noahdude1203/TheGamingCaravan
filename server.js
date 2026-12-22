const express = require('express');
const expresshbs = require('express-handlebars');
const path = require('path');

const app = express();
const port = process.env.PORT || 4005;

app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    next();
});

app.engine('handlebars', expresshbs.engine({
    defaultLayout: 'main',
    layoutsDir: path.join(__dirname, 'views', 'layouts')
}));

app.set('view engine', 'handlebars');
app.set('views', path.join(__dirname, 'views'));

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', function (req, res) {
    res.status(200).render('home', {
        pageTitle: 'The Gaming Caravan: Home'
    });
});

app.get('/about', function (req, res) {
    res.status(200).render('about', {
        pageTitle: 'About | The Gaming Caravan'
    });
});

app.get('/gallery', function (req, res) {
    res.status(200).render('gallery', {
        pageTitle: 'Gallery | The Gaming Caravan'
    });
});

app.get('/contact', function (req, res) {
    res.status(200).render('contact', {
        pageTitle: 'Contact | The Gaming Caravan'
    });
});

app.get(['/book', '/booking'], function (req, res) {
    res.status(200).render('booking', {
        pageTitle: 'Book with Us | The Gaming Caravan'
    });
});

app.use(function (req, res) {
    res.status(404).render('404', {
        pageTitle: 'Page Request Error'
    });
});
app.listen(port, function () {
  // http://localhost:4005
    console.log('== Server is listening on port', port);
});