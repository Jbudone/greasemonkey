// ==UserScript==
// @name         List Of Albums - Player Injection
// @version      1.6
// @description  try to take over the world!
// @author       You
// @match        https://en.wikipedia.org/wiki/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=wikipedia.org
// @updateURL    https://raw.githubusercontent.com/Jbudone/greasemonkey/refs/heads/main/wikialbums.user.js
// @downloadURL  https://raw.githubusercontent.com/Jbudone/greasemonkey/refs/heads/main/wikialbums.user.js
// @require      https://cdn.jsdelivr.net/npm/umbrellajs
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      nodewebsocket.glitchy.me
// ==/UserScript==

// TODO:
//
//   - popular songs loaded into static div
//   - button to go to next artist ; maybe on the side of youtube video, and on hover extend the width. Other buttons for swapping to popular songs of current album, or next album's popular song, etc.
//   - cleanup [Play Album] and [Close Album] button
//   - get view count for each song in the album on open: show which are most popular
//



(function() {
    'use strict';

    console.log("TESTING GREASEMONKEY UPDATE: 8");

    // Small server that keeps the listening history and does the YouTube searches. It only answers with an access token,
    // which is stored in Tampermonkey (menu: "Set access token"). Never put the token in this file: the repo is public.
    const API = 'https://nodewebsocket.glitchy.me/wikialbums';

    function api(method, path, data) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method,
                url: API + path,
                headers: {
                    'CF-Access-Client-Id': GM_getValue('accessId', ''),
                    'CF-Access-Client-Secret': GM_getValue('accessSecret', ''),
                    'Content-Type': 'application/json'
                },
                data: data ? JSON.stringify(data) : undefined,
                anonymous: true,
                redirect: 'error',
                timeout: 15000,
                onload: (r) => {
                    if (r.status !== 200) return reject(new Error(`wikialbums server: ${r.status}`));
                    try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(e); }
                },
                onerror: () => reject(new Error('wikialbums server: no connection')),
                ontimeout: () => reject(new Error('wikialbums server: timed out'))
            });
        });
    }

    GM_registerMenuCommand('Set access token', () => {
        const id = prompt('Client ID (ends in .access)');
        const secret = id && prompt('Client Secret');
        if (!id || !secret) return;
        // Accept the whole header line too, as Cloudflare shows it.
        const clean = (v) => v.replace(/^\s*CF-Access-Client-(Id|Secret)\s*:/i, '').trim();
        GM_setValue('accessId', clean(id));
        GM_setValue('accessSecret', clean(secret));
        location.reload();
    });

    let wikiPageYear = 0;
    let savedHistory = {};

    let YT = null;
    let YTPlayerEvents = null;
    let initialized = false;

    let activePlayer = {

    };

    const STYLE = `
        <style id='player-styles'>
        #player-container {
            position: fixed;
            display: flex;
            flex-direction: column;
            z-index: 100;

            width: 100%;
            height: 20%;
            top: 0px;

            background: #000;
        }

        #player-container.dropped {
            height: 80%;
        }

        #player-main {
            display: flex;

            background: #F00;
        }

        #player-main-bestsong {
            flex: auto;
        }

        #player-main-details {
            flex: auto;
        }

        #player-main-nextalbum {
            flex: auto;
        }

        #player-ctrls {
            display: flex;

            background: #0F0;
        }

        #player-ctrls-backward {
            flex: auto;
        }

        #player-ctrls-seekandpauseresume {
            flex: auto;
        }

        #player-ctrls-forward {
            flex: auto;
        }

        #player-dropdown {
            position:fixed;

            background: #00F;
        }

        #yt-iframe {
            height: 100%;
        }

        .viewed-album {
            color: green;
            font-weight: bold;
            background-color: bisque;
        }

        .viewing-album {
            font-weight: bold;
            background-color: green;
        }

        .btn:hover {
            cursor: pointer;
            font-weight: bold;
        }
        </style>
    `;

    const HTML = `
        <div id='player-container'>
            <div id='player-yt'></div>
            <div id='player-main'>
                <div id='player-main-bestsong'>
                    <span id='player-main-bestsong-btn' class='btn'> POPULAR SONG </span>
                </div>
                <div id='player-main-details'>
                    ARTIST ALBUM AND HITS
                </div>
                <div id='player-main-nextalbum'>
                    <span id='player-main-nextalbum-btn' class='btn'> NEXT ALBUM </span>
                </div>
            </div>
            <div id='player-ctrls'>
                <div id='player-ctrls-backward'>
                    <span id='player-ctrls-backward-btn' class='btn'> BACKWARD </span>
                </div>
                <div id='player-ctrls-seekandpauseresume'>
                    <div id='player-ctrls-seek'>
                        <span id='player-ctrls-seek-btn'> SEEK </span>
                    </div>
                    <div id='player-ctrls-pauseresume'>
                        <span id='player-ctrls-pauseresume-btn' class='btn'> PAUSE RESUME </span>
                    </div>
                </div>
                <div id='player-ctrls-forward'>
                    <span id='player-ctrls-forward-btn' class='btn'> FORWARD </span>
                </div>
            </div>
            <div id='player-dropdown'>
                <span id='player-dropdown-btn' class='btn'> DROPDOWN </span>
            </div>
        </div>
    `;

    const onAlbumSelectCbs = [];
    function onAlbumSelect(fn) {
        onAlbumSelectCbs.length = 0;
        onAlbumSelectCbs.push(fn);
    }

    function doAlbumSelect(data) {
        for (let i = 0; i < onAlbumSelectCbs.length; ++i) {
            onAlbumSelectCbs[i](data);
        }
    }

    // Function to fetch player embed code from YouTube API
    async function fetchFromYoutube(artist, album) {
        try {
            const { playlistId } = await api('GET', `/playlist?artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}`);
            if (playlistId) {
                return `<iframe id='yt-iframe' width="100%" height="115" src="https://www.youtube.com/embed/videoseries?list=${encodeURIComponent(playlistId)}&enablejsapi=1" frameborder="0" allowfullscreen></iframe>`;
            }
        } catch (error) {
            console.error('Error fetching from YouTube:', error);
        }
        return null;
    }

    // Function to fetch player embed code from Spotify API
    async function fetchFromSpotify(artist, album) {
        // Implement Spotify API interaction
        // Return embed code or URL
        // Note: Requires handling OAuth
        return null;
    }

    async function scrapeSingles(link) {
        //return new Promise((resolve, reject) => {
        let getResponse = await fetch(link.href);
        let response = await getResponse.text();
            //GM_xmlhttpRequest({
            //    method: "GET",
            //    url: link.href,
            //    onload: function(response) {
                    try {
                        const parser = new DOMParser();
                        const doc = parser.parseFromString(response, "text/html");
                        const infobox = doc.querySelector('.infobox');
                        if (infobox) {
                            const singlesRow = Array.from(infobox.querySelectorAll('tr'))
                                .find(row => row.textContent.includes(`Singles from `));
                            if (singlesRow) {
                                // Extract and process the list of singles
                                const singles = singlesRow.nextElementSibling.textContent; // Or other logic as needed
                                return singles;
                            } else {
                                return null;
                            }
                        } else {
                            return null;
                        }
                    } catch (error) {
                        return null;
                    }
            //    },
            //    onerror: function(error) {
            //        reject(error);
            //    }
            //});
        //});
    }

    // Main function to fetch player
    async function fetchPlayer(artist, album) {
        let playerCode = await fetchFromYoutube(artist, album);
        if (!playerCode) {
            playerCode = await fetchFromSpotify(artist, album);
        }
        return playerCode;
    }

    function getGlobalOffset(element) {
        let getOffset = (element) => {
            if (element == null) return 0;
            let elOffset = element.offsetTop;
            return elOffset + getOffset(element.offsetParent);
        }

        let globalOffset = getOffset(element, 0);
        return globalOffset;
    }

    function hasViewedAlbum(artist, album) {
        return savedHistory && savedHistory[artist] && savedHistory[artist][album];
    }

    function createButton(id, artistCell, albumCell, artist, album) {
        const button = document.createElement('button');
        button.id = id;
        button.textContent = 'Play Album';

        button.dataset.artist = artist;
        button.dataset.album = album;
        button.dataset.isPlayerActive = "false";
        button.style.display = 'none'; // Initially hidden

        const onClick = async function() {

            if (!initialized) {
                console.log("Not initialized yet -- ignoring button click");
                return;
            }

            if (activePlayer.button == button) {
                // This is the player. Closing
                activePlayer.close();
                return;
            } else if (activePlayer.button) {
                // There's already a player running. Close that one first
                activePlayer.close();
            }

            // Open new player
            activePlayer.button = button;
            activePlayer.close = async function() {

                activePlayer.button = null;
                activePlayer.close = null;

                // already playing, close
                console.log("Closing player");
                // FIXME
                u('#player-yt').html('');
                //const playerDiv = document.body.querySelector('#player-container');
                //if (playerDiv) {
                //    //artistCell.removeChild(playerDiv);
                //    //document.body.removeChild(playerDiv);
                //    playerDiv.remove();
                //}

                const singlesDiv = albumCell.querySelector('.singles-container');
                if (singlesDiv) {
                    albumCell.removeChild(singlesDiv);
                }
                button.textContent = 'Play Album';
                button.dataset.isPlayerActive = 'false';

                // Save history
                const artist = button.dataset.artist;
                const album = button.dataset.album;
                if (!savedHistory[artist]) savedHistory[artist] = {};
                savedHistory[artist][album] = true;
                const th = button.parentElement.parentElement;
                th.classList.add('viewed-album');
                th.classList.remove('viewing-album');

                if (wikiPageYear) {
                    api('POST', '/history', { year: wikiPageYear, artist, album })
                        .catch((e) => console.error('Album not saved to history:', e));
                }
            };




            // Extract artist and album from the row, then fetch and inject player
            activePlayer.button = button;
            console.log("Opening player");
            const artist = this.dataset.artist;
            const album = this.dataset.album;
            const playerCode = await fetchPlayer(artist, album);
            if (playerCode) {
                // FIXME
                //const playerDiv = document.createElement('div');
                console.log('a');
                const th = button.parentElement.parentElement;
                th.classList.add('viewing-album');
                u('#player-yt').html(playerCode);
                console.log('b');
                //playerDiv.innerHTML = playerCode;
                //playerDiv.classList.add('player-container');
                ////artistCell.appendChild(playerDiv);
                //document.body.prepend(playerDiv);
                button.textContent = 'Close Player';
                button.dataset.isPlayerActive = 'true';
                console.log('c');

                let albumLink = albumCell.querySelector('a');
                if (albumLink) {
                    let singles = await scrapeSingles(albumLink);
                    const singlesDiv = document.createElement('div');
                    singlesDiv.innerHTML = singles;
                    singlesDiv.classList.add('singles-container');
                    albumCell.appendChild(singlesDiv);
                }

                // NOTE: YT belongs to a separate realm than userscript; so these events need to be specified in our injected script
                var player = new YT.Player('yt-iframe', YTPlayerEvents);
                doAlbumSelect({
                    activePlayer
                });
            }


            // NOTE: Injection/Dejection can cause window to scroll out of view
            //setTimeout(() => {
            //    const buttonParentEl = button.parentElement; // NOTE: button is sometimes hidden, so we can't read its offset nor offsetParent easily
            //    const buttonOffset = getGlobalOffset(buttonParentEl);
            //    window.scroll(0, buttonOffset);
            //}, 100);
        };

        button.addEventListener('click', onClick, true);
        //button.onclick = onClick;

        return button;
    }

    function addStyles() {
        u('body').append(STYLE);
    }

    function addPlayer() {
        u('body').prepend(HTML);

        u('#player-container').data({ dropped: '0' });

        u('#player-dropdown-btn').on('click', () => {
            const el = u('#player-container');
            el.toggleClass('dropped');
        });

        onAlbumSelect((data) => {
            console.log('onAlbumSelect');
            const button = data.activePlayer.button;
            console.log(button.dataset.nextButtonId);
            const nextAlbumBtn = u('#' + button.dataset.nextButtonId).first();
            u('#player-main-nextalbum-btn').text(`Next Album: ${nextAlbumBtn.dataset.artist} - ${nextAlbumBtn.dataset.album}`);
            u('#player-main-nextalbum-btn').on('click', (player) => {
                console.log('Clicking next button');
                if (nextAlbumBtn) {
                    console.log('Do Click');
                    nextAlbumBtn.click();
                }
            });
        });
    }

    function addButtonsToTables() {
        const rows = document.querySelectorAll('.wikitable tbody tr');

        let totalButtons = 0;
        let previousButton = null;
        rows.forEach(row => {
            let validRow = false;
            let artist = "", album = "";
            let artistCell = null, albumCell = null;
            if (row.cells.length == 5) {
                validRow = true;
                artistCell = row.cells[0];
                albumCell = row.cells[1];
            } else if (row.cells.length == 6) {
                validRow = true;
                artistCell = row.cells[1];
                albumCell = row.cells[2];
            }

            if (validRow) {
                artist = artistCell.innerText;
                album = albumCell.innerText;
                const id = `wikialbum-button-${totalButtons}`;
                const button = createButton(id, artistCell, albumCell, artist, album);
                artistCell.appendChild(button);
                ++totalButtons;

                if (previousButton) {
                    previousButton.dataset.nextButtonId = id;
                    button.dataset.previousButtonId = previousButton.id;
                }

                // Show button on hover
                artistCell.onmouseenter = () => button.style.display = '';
                artistCell.onmouseleave = () => button.style.display = 'none';

                // Have we already viewed this?
                let viewedAlbum = hasViewedAlbum(artist, album);
                if (viewedAlbum) {
                    row.classList.add('viewed-album');
                }

                previousButton = button;
            }
        });


        //var player;
        // function defined in here belongs to its own "realm"
        // have to define this function in a script that belongs in the same realm as the YT script
        const YTOnReadyScriptEl = document.createElement('script');
        YTOnReadyScriptEl.id = 'YT-on-ready-script';
        YTOnReadyScriptEl.textContent = `
            function onYouTubeIframeAPIReady() {
                console.log("ONYOUTUBELOAD");
                //player = new YT.Player('yt-iframe', {
                //    events: {
                //        'onReady': onPlayerReady,
                //        'onStateChange': onPlayerStateChange
                //    }
                //});
            }

            function onPlayerReady(event) {
            }

            function onPlayerStateChange(event) {
            }

            window['onPlayerReady'] = onPlayerReady;
            window['onPlayerStateChange'] = onPlayerStateChange;

            window['YTPlayerEvents'] = {
                events: {
                    'onReady': onPlayerReady,
                    'onStateChange': onPlayerStateChange
                }
            };
        `;
        document.head.appendChild(YTOnReadyScriptEl);
        //var firstScriptTag = document.getElementsByTagName('script')[0];
        //firstScriptTag.parentNode.insertBefore(YTOnReadyScriptEl, firstScriptTag);

        var tag = document.createElement('script');
        tag.id = 'yt-iframe-api';
        tag.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(tag);
        //YTOnReadyScriptEl.parentNode.insertBefore(tag, YTOnReadyScriptEl);

        //function onPlayerReady(event) {
        //    debugger;
        //    window['player'] = player;
        //}
        //function onPlayerStateChange(event) {
        //}
        //

        let onDependenciesReady = () => {
            console.log('Dependencies ready');
            initialized = true;
            YT = unsafeWindow['YT'];
            YTPlayerEvents = unsafeWindow['YTPlayerEvents'];
        };

        let waitUntilDependenciesReady = () => {
            if (unsafeWindow['YT']) {
                onDependenciesReady();
                return;
            }

            setTimeout(waitUntilDependenciesReady, 100);
        };

        waitUntilDependenciesReady();
    }

    async function loadStorage() {
      
        const yearPart = window.location.pathname.match(/List_of_(\d+)_albums/);
        wikiPageYear = (yearPart && yearPart.length == 2) ? yearPart[1] : 0;

        // fetch saved history
        let savedHistoryRaw = [];
        if (wikiPageYear) {
            try { savedHistoryRaw = await api('GET', `/history?year=${wikiPageYear}`); }
            catch (e) { console.error('Could not load history:', e); }
        }

        savedHistory = {}; // { artist[] {album} }
        for (let i = 0; i < savedHistoryRaw.length; ++i) {
            const artist = savedHistoryRaw[i].artist;
            const album = savedHistoryRaw[i].album;
            if (!savedHistory[artist]) { savedHistory[artist] = {}; }
            savedHistory[artist][album] = true;
        }
    }

    async function addScripts() {
        // NOTE: this might work via tampernonkey @require instead
        
        return new Promise((resolve) => {

            u('main').attr('style', 'background: #F00' );
            /*
            var scriptEl = document.createElement('script');
            scriptEl.id = 'script-umbrellajs';
            scriptEl.src = 'https://cdn.jsdelivr.net/npm/umbrellajs';

            scriptEl.onload = () => {
                console.log("Umbrella has been loaded");
                debugger;
                unsafeWindow['u'] = u;
                resolve();
            };
            document.head.appendChild(scriptEl);
            */
            resolve();
        });
    }

    async function bootstrap() {

        //await addScripts();

        addStyles();
        addPlayer();
        addButtonsToTables();
    }

    async function initialLoad() {
        await loadStorage();
        await bootstrap();
    };

    console.log("JOSH: LOADED SCRIPT");
    if (document.readyState !== 'loading') {
        initialLoad();
    } else {
        document.addEventListener('DOMContentLoaded', initialLoad);
    }

    unsafeWindow['fetchPlayer'] = fetchPlayer;
    unsafeWindow['addButtonsToTables'] = addButtonsToTables;
})();
