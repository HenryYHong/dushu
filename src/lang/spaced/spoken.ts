// Everyday phrases a learner searches for that the dictionaries lack as entries, or have only as their words. Found by the search and
// on a saved card; never joined in a book, where the words read one by one.
import type { LangId } from '../types';

export const SPOKEN: Partial<Record<LangId, Readonly<Record<string, string>>>> = {
  es: { 'por qué': 'why', 'qué tal': 'how’s it going', 'cómo estás': 'how are you', 'de nada': 'you’re welcome', 'hasta luego': 'see you later', 'lo siento': 'I’m sorry', 'me llamo': 'my name is', 'cuánto cuesta': 'how much does it cost', 'qué hora es': 'what time is it', 'buenas noches': 'good evening, good night' },
  fr: { "s'il vous plaît": 'please', "s'il te plaît": 'please (to a friend)', 'est-ce que': 'makes a yes-or-no question', "qu'est-ce que": 'what', 'comment ça va': 'how are you', 'de rien': 'you’re welcome', 'à bientôt': 'see you soon', "je m'appelle": 'my name is', 'bonne nuit': 'good night', 'il y a': 'there is, there are' },
  de: { "wie geht's": 'how are you', 'wie geht es Ihnen': 'how are you (formal)', 'es tut mir leid': 'I’m sorry', 'ich heiße': 'my name is', 'guten Morgen': 'good morning', 'gute Nacht': 'good night', 'bis später': 'see you later', 'wie viel': 'how much' },
  it: { 'come stai': 'how are you', 'come va': 'how’s it going', 'mi dispiace': 'I’m sorry', 'mi chiamo': 'my name is', 'buona notte': 'good night', 'quanto costa': 'how much does it cost', 'per piacere': 'please', 'a presto': 'see you soon' },
  pt: { 'por favor': 'please', 'tudo bem': 'all right; how are you', 'bom dia': 'good morning', 'boa tarde': 'good afternoon', 'boa noite': 'good evening, good night', 'de nada': 'you’re welcome', 'com licença': 'excuse me', 'até logo': 'see you later', 'quanto custa': 'how much does it cost' },
  ru: { 'как дела': 'how are you', 'меня зовут': 'my name is', 'сколько стоит': 'how much does it cost', 'спокойной ночи': 'good night', 'доброе утро': 'good morning', 'добрый день': 'good afternoon', 'не за что': 'you’re welcome' },
};
