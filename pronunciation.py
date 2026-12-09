"""Conservative Korean boundary rules for the Japanese Teto voicebank.

The original text is still used to generate the Yuna guide. The output of
this module contains exactly one spoken syllable for each original syllable.
"""
import re

ONSETS = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"
VOWELS = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ"
CODAS = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"
ASPIRATED = {"ㄱ": "ㅋ", "ㄷ": "ㅌ", "ㅂ": "ㅍ", "ㅈ": "ㅊ"}
H_CLUSTER = {"ㅎ": " ", "ㄶ": "ㄴ", "ㅀ": "ㄹ"}
CLUSTERS = {
    "ㄳ": "ㄱㅅ", "ㄵ": "ㄴㅈ", "ㄶ": "ㄴㅎ", "ㄺ": "ㄹㄱ", "ㄻ": "ㄹㅁ",
    "ㄼ": "ㄹㅂ", "ㄽ": "ㄹㅅ", "ㄾ": "ㄹㅌ", "ㄿ": "ㄹㅍ", "ㅀ": "ㄹㅎ", "ㅄ": "ㅂㅅ",
}
NASAL = {
    **dict.fromkeys("ㄱㄲㅋㄳㄺ", "ㅇ"),
    **dict.fromkeys("ㄷㅅㅆㅈㅊㅌㅎ", "ㄴ"),
    **dict.fromkeys("ㅂㅍㄼㄿㅄ", "ㅁ"),
}
EXCEPTIONS = {
    "깻잎": "깬닢", "나뭇잎": "나문닢", "꽃잎": "꼰닢", "홑이불": "혼니불",
    "담요": "담뇨", "맨입": "맨닙", "색연필": "생년필", "밭이랑": "반니랑",
}


def split(syllable):
    onset, rest = divmod(ord(syllable) - 0xAC00, 21 * 28)
    vowel, coda = divmod(rest, 28)
    return [ONSETS[onset], VOWELS[vowel], CODAS[coda]]


def join(syllable):
    onset, vowel, coda = syllable
    return chr(0xAC00 + (ONSETS.index(onset) * 21 + VOWELS.index(vowel)) * 28 + CODAS.index(coda))


def pronounce_word(word):
    for spelling, sound in EXCEPTIONS.items():
        if word.startswith(spelling):
            word = sound + word[len(spelling):]
            break
    parts = [split(letter) for letter in word]
    for left, right in zip(parts, parts[1:]):
        coda, onset, vowel = left[2], right[0], right[1]
        if coda in H_CLUSTER and onset in ASPIRATED:
            left[2], right[0] = H_CLUSTER[coda], ASPIRATED[onset]
        elif coda == "ㅎ" and onset == "ㅅ":
            left[2], right[0] = " ", "ㅆ"
        elif onset in ("ㄴ", "ㅁ") and coda in NASAL:
            left[2] = NASAL[coda]
        elif onset == "ㅎ" and coda in ASPIRATED:
            left[2], right[0] = " ", "ㅊ" if coda == "ㄷ" and vowel == "ㅣ" else ASPIRATED[coda]
        elif onset == "ㅇ" and coda not in (" ", "ㅇ"):
            if coda in H_CLUSTER:
                left[2] = " "
                if H_CLUSTER[coda] != " ":
                    right[0] = H_CLUSTER[coda]
            else:
                kept, moved = CLUSTERS.get(coda, " " + coda)
                if vowel == "ㅣ" and moved in ("ㄷ", "ㅌ"):
                    moved = "ㅈ" if moved == "ㄷ" else "ㅊ"
                elif coda in ("ㄽ", "ㅄ"):
                    moved = "ㅆ"
                left[2], right[0] = kept, moved
    return "".join(map(join, parts))


def spoken_syllables(text):
    return list("".join(pronounce_word(word) for word in re.findall("[가-힣]+", text)))
