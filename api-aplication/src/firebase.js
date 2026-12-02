// Mesmo projeto Firebase do app (frontend-aplication). A apiKey de app web
// é pública por design; o acesso é controlado pelas regras do Firestore e
// pelas Cloud Functions (X-Device-Key / ID token).
import firebase from 'firebase/compat/app';
import 'firebase/compat/auth';
import 'firebase/compat/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyBFZvQeulc-HcJ0mg4pkJ3PaYT6fjkau6U",
  authDomain: "projectairguard.firebaseapp.com",
  projectId: "projectairguard",
  storageBucket: "projectairguard.appspot.com",
  messagingSenderId: "676272574243",
  appId: "1:676272574243:web:14e7455fcda2cdabba4696",
};

if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);

export const auth = firebase.auth();
export const db = firebase.firestore();

// As funções são servidas pelo próprio site (rewrites do firebase.json):
//   /api/ingest, /api/deviceData, /api/deviceConfig
export const API_BASE = '/api';
export const FUNCTIONS_URL = 'https://us-central1-projectairguard.cloudfunctions.net';
